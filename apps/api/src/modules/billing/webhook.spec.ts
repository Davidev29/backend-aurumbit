// Testes do webhook Asaas (Fase 4, PROJECT.md §5).
// Persistência em SQLite real (Prisma) via createTestDb; fila em memória.

import { UnauthorizedException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { InMemoryWebhookQueue } from './webhook.queue';
import { BillingWebhookService, PaymentApplyPort, WebhookMetrics } from './webhook.service';
import {
  IllegalWebhookTransition,
  WEBHOOK_PROVIDER,
  assertWebhookTransition,
  buildWebhookEventId,
  buildWebhookExternalId,
  parseAsaasEnvelope,
  timingSafeTokenEqual,
} from './webhook.transitions';

jest.setTimeout(30_000);

const SECRET = 'test-webhook-secret-32-chars-min!!!';

function makeMetrics(): WebhookMetrics & { calls: string[] } {
  const calls: string[] = [];
  return { calls, inc: (n) => void calls.push(n) };
}

const BODY = {
  event: 'PAYMENT_CONFIRMED',
  payment: { id: 'pay_1', value: 100, confirmedDate: '2026-10-10' },
};

describe('webhook (SQLite real)', () => {
  let db: TestDb;
  let queue: InMemoryWebhookQueue;
  let metrics: WebhookMetrics & { calls: string[] };
  let s: BillingWebhookService;

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.cleanup();
  });

  const savedSecret = process.env.ASAAS_WEBHOOK_SECRET;
  const savedAllowlist = process.env.ASAAS_IP_ALLOWLIST;

  beforeEach(async () => {
    await db.prisma.billingWebhookReceipt.deleteMany();
    await db.prisma.billingPayment.deleteMany();
    queue = new InMemoryWebhookQueue();
    metrics = makeMetrics();
    s = new BillingWebhookService(db.prisma, queue).withMetrics(metrics);
    // Fixa o env do teste (importar @prisma/client carrega o .env do dev).
    process.env.ASAAS_WEBHOOK_SECRET = SECRET;
    delete process.env.ASAAS_IP_ALLOWLIST;
  });

  afterEach(() => {
    if (savedSecret === undefined) delete process.env.ASAAS_WEBHOOK_SECRET;
    else process.env.ASAAS_WEBHOOK_SECRET = savedSecret;
    if (savedAllowlist === undefined) delete process.env.ASAAS_IP_ALLOWLIST;
    else process.env.ASAAS_IP_ALLOWLIST = savedAllowlist;
  });

  function seedReceipt(externalId: string, status: string, payload: Prisma.InputJsonValue) {
    return db.prisma.billingWebhookReceipt.create({
      data: { provider: WEBHOOK_PROVIDER, externalId, status, payload },
    });
  }

  function seedPayment(over: Partial<Prisma.BillingPaymentUncheckedCreateInput> = {}) {
    const n = Math.random().toString(16).slice(2);
    return db.prisma.billingPayment.create({
      data: {
        id: `pay-${n}`,
        provider: WEBHOOK_PROVIDER,
        externalId: `ext-${n}`,
        customerId: 'cust-1',
        amountCents: 100,
        status: 'PENDING',
        idempotencyKey: `key-${n}`,
        ...over,
      },
    });
  }

  describe('parseAsaasEnvelope', () => {
    it('extrai event/paymentId e deriva externalId/eventId idempotentes', () => {
      const p = parseAsaasEnvelope(BODY);
      expect(p).toMatchObject({ event: 'PAYMENT_CONFIRMED', paymentId: 'pay_1' });
      expect(p?.externalId).toBe('PAYMENT_CONFIRMED:pay_1');
      expect(p?.eventId).toBe('wh:asaas:PAYMENT_CONFIRMED:pay_1');
      expect(buildWebhookExternalId('PAYMENT_CONFIRMED', 'pay_1')).toBe(p?.externalId);
      expect(buildWebhookEventId(p!.externalId)).toBe(p?.eventId);
    });
    it('rejeita payload sem identidade (controller → 400, sem persistir)', () => {
      expect(parseAsaasEnvelope({ event: 'X' })).toBeNull();
      expect(parseAsaasEnvelope(null)).toBeNull();
      expect(parseAsaasEnvelope({ payment: { id: 'p' } })).toBeNull();
    });
  });

  describe('webhook duplicate/idempotente', () => {
    it('segundo POST do mesmo evento → 200 duplicate, sem reenfileirar', async () => {
      const input = { rawBody: JSON.stringify(BODY), body: BODY, tokenHeader: SECRET, ip: '1.2.3.4' };
      const first = await s.receive(input);
      expect(first).toMatchObject({ duplicate: false, externalId: 'PAYMENT_CONFIRMED:pay_1' });
      const second = await s.receive(input);
      expect(second).toMatchObject({ duplicate: true, eventId: first.eventId });
      expect(queue.added).toHaveLength(1); // mesmo pipeline, jobId = eventId
      expect(queue.added[0]!.data).toMatchObject({ kind: 'webhook', eventId: first.eventId });
      expect(metrics.calls).toEqual(['billing.webhook.received', 'billing.webhook.duplicate']);

      const receipts = await db.prisma.billingWebhookReceipt.findMany();
      expect(receipts).toHaveLength(1);
      expect(receipts[0]!.status).toBe('RECEIVED');
      expect(receipts[0]!.payload).toMatchObject({ body: BODY });
    });

    it('token inválido → 401; segredo ausente → 503 (fail-closed)', async () => {
      await expect(
        s.receive({ rawBody: '{}', body: BODY, tokenHeader: 'errado', ip: 'x' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      delete process.env.ASAAS_WEBHOOK_SECRET;
      await expect(
        s.receive({ rawBody: '{}', body: BODY, tokenHeader: SECRET, ip: 'x' }),
      ).rejects.toThrow('segredo não configurado');
      expect(await db.prisma.billingWebhookReceipt.count()).toBe(0);
    });
  });

  describe('assertWebhookTransition (ilegal → REJECTED)', () => {
    it('RECEIVED→APPLIED direto é ilegal (exige VALIDATED no meio)', () => {
      expect(() => assertWebhookTransition('RECEIVED', 'APPLIED')).toThrow(IllegalWebhookTransition);
      expect(() => assertWebhookTransition('APPLIED', 'VALIDATED')).toThrow(IllegalWebhookTransition);
      expect(() => assertWebhookTransition('APPLIED', 'APPLIED')).toThrow(IllegalWebhookTransition);
      expect(() => assertWebhookTransition('REJECTED', 'VALIDATED')).toThrow(IllegalWebhookTransition);
    });

    it('fluxo legal não lança; service.transitionReceipt aplica condicional', async () => {
      expect(() => assertWebhookTransition('RECEIVED', 'VALIDATED')).not.toThrow();
      expect(() => assertWebhookTransition('VALIDATED', 'APPLIED')).not.toThrow();
      await seedReceipt('PAYMENT_CONFIRMED:pay_1', 'RECEIVED', {});
      await expect(
        s.transitionReceipt('PAYMENT_CONFIRMED:pay_1', 'APPLIED', 'VALIDATED'),
      ).rejects.toBeInstanceOf(IllegalWebhookTransition);
      expect(await s.transitionReceipt('PAYMENT_CONFIRMED:pay_1', 'RECEIVED', 'VALIDATED')).toBe(true);
      const row = await db.prisma.billingWebhookReceipt.findUniqueOrThrow({
        where: { provider_externalId: { provider: WEBHOOK_PROVIDER, externalId: 'PAYMENT_CONFIRMED:pay_1' } },
      });
      expect(row.status).toBe('VALIDATED');
      // from não casa mais → falso (sem sobrescrever)
      expect(await s.transitionReceipt('PAYMENT_CONFIRMED:pay_1', 'RECEIVED', 'VALIDATED')).toBe(false);
    });

    it('evento desconhecido → REJECTED + alerta, sem tocar pagamento', async () => {
      await seedReceipt('WEIRD_EVENT:pay_9', 'RECEIVED', {
        body: { event: 'WEIRD_EVENT', payment: { id: 'pay_9' } },
      });
      const applied: unknown[] = [];
      const port: PaymentApplyPort = {
        apply: async (i) => (applied.push(i), { applied: true as const }),
      };
      s.withApplyPort(port);
      const out = await s.applyReceipt('WEIRD_EVENT:pay_9');
      expect(out.status).toBe('REJECTED');
      const row = await db.prisma.billingWebhookReceipt.findUniqueOrThrow({
        where: { provider_externalId: { provider: WEBHOOK_PROVIDER, externalId: 'WEIRD_EVENT:pay_9' } },
      });
      expect(row.status).toBe('REJECTED');
      expect(applied).toHaveLength(0); // sem sobrescrever domínio
      expect(metrics.calls).toContain('billing.webhook.rejected');
    });
  });

  describe('applyReceipt VALIDATED→APPLIED', () => {
    it('happy path: RECEIVED→VALIDATED→APPLIED via assertTransition', async () => {
      await seedReceipt('PAYMENT_CONFIRMED:pay_1', 'RECEIVED', { body: BODY });
      const seen: unknown[] = [];
      s.withApplyPort({ apply: async (i) => (seen.push(i), { applied: true as const }) });
      const out = await s.applyReceipt('PAYMENT_CONFIRMED:pay_1');
      expect(out).toMatchObject({ status: 'APPLIED' });
      const row = await db.prisma.billingWebhookReceipt.findUniqueOrThrow({
        where: { provider_externalId: { provider: WEBHOOK_PROVIDER, externalId: 'PAYMENT_CONFIRMED:pay_1' } },
      });
      expect(row.status).toBe('APPLIED');
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        event: 'PAYMENT_CONFIRMED',
        target: 'CONFIRMED',
        paymentId: 'pay_1',
      });
      expect(metrics.calls).toContain('billing.webhook.applied');
      // replay de terminal → idempotente, sem reaplicar
      const again = await s.applyReceipt('PAYMENT_CONFIRMED:pay_1');
      expect(again).toMatchObject({ duplicate: true });
      expect(seen).toHaveLength(1);
    });
  });

  describe('applyRecon (evento sintético)', () => {
    it('payment-ausente e já-terminal viram no-op (sem retry)', async () => {
      await seedPayment({ externalId: 'pay_t', status: 'CONFIRMED', amountCents: 100 });
      await expect(
        s.applyRecon({ paymentExternalId: 'pay_x', remoteStatus: 'CONFIRMED', remoteAmountCents: 100 }),
      ).resolves.toMatchObject({ reconciled: false, reason: 'payment-ausente' });
      await expect(
        s.applyRecon({ paymentExternalId: 'pay_t', remoteStatus: 'CONFIRMED', remoteAmountCents: 100 }),
      ).resolves.toMatchObject({ reconciled: false, reason: 'já-terminal' });
    });

    it('PENDING + remoto CONFIRMED mesmo valor → reconciled via applyPort', async () => {
      await seedPayment({ externalId: 'pay_1', status: 'PENDING', amountCents: 10000 });
      s.withApplyPort({ apply: async () => ({ applied: true as const }) });
      const out = await s.applyRecon({
        paymentExternalId: 'pay_1',
        remoteStatus: 'RECEIVED',
        remoteAmountCents: 10000,
      });
      expect(out).toMatchObject({ reconciled: true });
    });

    it('valor divergente → no-op + alerta (sem aplicar)', async () => {
      await seedPayment({ externalId: 'pay_1', status: 'PENDING', amountCents: 10000 });
      let called = 0;
      s.withApplyPort({ apply: async () => (called++, { applied: true as const }) });
      const out = await s.applyRecon({
        paymentExternalId: 'pay_1',
        remoteStatus: 'CONFIRMED',
        remoteAmountCents: 9999,
      });
      expect(out).toMatchObject({ reconciled: false, reason: 'valor-divergente' });
      expect(called).toBe(0);
    });
  });

  describe('timing-safe', () => {
    it('igual true; diferente/tamanho/ausente false sem lançar', () => {
      expect(timingSafeTokenEqual(SECRET, SECRET)).toBe(true);
      expect(timingSafeTokenEqual('a'.repeat(SECRET.length), SECRET)).toBe(false);
      expect(timingSafeTokenEqual('curto', SECRET)).toBe(false);
      expect(timingSafeTokenEqual('', SECRET)).toBe(false);
    });
  });
});
