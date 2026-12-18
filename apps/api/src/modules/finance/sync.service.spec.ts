import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { FinanceSyncService, projectionMarkerIdOf, type FinanceEnvelope } from './sync.service';
import { financeSyncJobOptions } from './sync.queue';
import { classifyRefund, normalizeFinanceTopic, shouldApplyFinanceEvent } from './sync.transitions';

// Integração real com SQLite/Prisma (sem fake de SQL): o sync roda contra o
// schema único e as asserções são de estado no banco (recebíveis,
// lançamentos, snapshots e outbox), preservando as regras da Fase 5:
// idempotência por eventId, dupla guarda do lançamento, fora de ordem e
// invalidação de projeção.
jest.setTimeout(30_000);

const PAYLOAD_CONFIRMED = {
  provider: 'ASAAS',
  externalId: 'pay-ext-1',
  invoiceId: 'inv-1',
  customerId: 'cust-1',
  amountCents: 1000,
  paidAt: '2026-10-10T12:00:00.000Z',
  occurredAt: '2026-10-10T12:00:00.000Z',
};

function envelope(over: Partial<FinanceEnvelope> & { type?: string; topic?: string }): FinanceEnvelope {
  return { eventId: 'evt-1', type: 'PaymentConfirmed', payload: {}, ...over };
}

describe('FinanceSyncService (SQLite real)', () => {
  let db: TestDb;
  let svc: FinanceSyncService;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new FinanceSyncService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.financeFinancialTransaction.deleteMany();
    await db.prisma.financeFinanceOutbox.deleteMany();
    await db.prisma.financeFinanceOutboxEvent.deleteMany();
    await db.prisma.financeFinanceAutomationJob.deleteMany();
    await db.prisma.financeFinanceNotification.deleteMany();
    await db.prisma.financeProjectionSnapshot.deleteMany();
    await db.prisma.financeFinanceProcessedEvent.deleteMany();
    await db.prisma.financeReceivable.deleteMany();
    await db.prisma.financePayable.deleteMany();
    await db.prisma.financeFinancialAccount.deleteMany();
    await db.prisma.financeFinancialCategory.deleteMany();
  });

  const txns = () => db.prisma.financeFinancialTransaction.findMany();
  const outbox = () => db.prisma.financeFinanceOutboxEvent.findMany();

  describe('PaymentConfirmed', () => {
    it('aplica RECEBIDO + INCOME + outbox na mesma transação', async () => {
      const out = await svc.handleEnvelope(
        envelope({ eventId: 'evt-conf-1', payload: { ...PAYLOAD_CONFIRMED } }),
      );

      expect(out.status).toBe('applied');
      const rec = await db.prisma.financeReceivable.findFirst({
        where: { provider: 'ASAAS', externalId: 'pay-ext-1' },
      });
      expect(rec?.status).toBe('RECEBIDO');
      const rows = await txns();
      expect(rows).toHaveLength(1);
      expect(rows[0].kind).toBe('INCOME');
      expect(rows[0].amountCents).toBe(1000);
      expect((await outbox()).map((o) => o.type)).toEqual(['FinanceTransactionPosted']);
    });

    it('replay do mesmo eventId não duplica Transaction nem saldo', async () => {
      const first = envelope({ eventId: 'evt-conf-2', payload: { ...PAYLOAD_CONFIRMED, externalId: 'pay-ext-2' } });
      expect((await svc.handleEnvelope(first)).status).toBe('applied');
      expect(await svc.handleEnvelope(first)).toEqual({ status: 'duplicate', eventId: 'evt-conf-2' });

      expect(await txns()).toHaveLength(1);
      expect(await outbox()).toHaveLength(1);
      const saldo = (await txns()).reduce((s, t) => s + t.amountCents, 0);
      expect(saldo).toBe(1000);
    });

    it('segunda via do mesmo pagamento (eventId novo, ex. recon) não duplica lançamento', async () => {
      await svc.handleEnvelope(
        envelope({ eventId: 'evt-conf-3', payload: { ...PAYLOAD_CONFIRMED, externalId: 'pay-ext-3' } }),
      );
      const second = await svc.handleEnvelope(
        envelope({ eventId: 'recon:pay-ext-3:2026-10-10', payload: { ...PAYLOAD_CONFIRMED, externalId: 'pay-ext-3' } }),
      );

      expect(second.status).toBe('noop'); // receivable atualizado, txn em conflito → sem outbox nova
      expect(await txns()).toHaveLength(1);
      expect(await outbox()).toHaveLength(1);
    });
  });

  describe('fora de ordem nunca regride', () => {
    it('PaymentFailed antigo após RECEBIDO mantém RECEBIDO sem ReceivableOverdue', async () => {
      await svc.handleEnvelope(
        envelope({ eventId: 'evt-c4', payload: { ...PAYLOAD_CONFIRMED, externalId: 'pay-ext-4' } }),
      );
      const failed = await svc.handleEnvelope(
        envelope({
          eventId: 'evt-f4',
          type: 'PaymentFailed',
          occurredAt: '2026-10-09T00:00:00.000Z', // mais antigo que o paidAt
          payload: { provider: 'ASAAS', externalId: 'pay-ext-4', amountCents: 1000, dueDate: '2026-10-01T00:00:00.000Z' },
        }),
      );

      expect(failed.status).toBe('noop');
      expect(
        (await db.prisma.financeReceivable.findFirst({ where: { provider: 'ASAAS', externalId: 'pay-ext-4' } }))?.status,
      ).toBe('RECEBIDO');
      expect((await outbox()).map((o) => o.type)).toEqual(['FinanceTransactionPosted']);
    });

    it('InvoiceOverdue após RECEBIDO não regride', async () => {
      await svc.handleEnvelope(
        envelope({ eventId: 'evt-c5', payload: { ...PAYLOAD_CONFIRMED, externalId: 'pay-ext-5' } }),
      );
      const overdue = await svc.handleEnvelope(
        envelope({
          eventId: 'evt-o5',
          type: 'InvoiceOverdue',
          payload: { invoiceId: 'inv-1', asaasInvoiceId: 'pay-ext-5', amountCents: 1000, dueDate: '2026-10-01T00:00:00.000Z' },
        }),
      );

      expect(overdue.status).toBe('noop');
      expect(
        (await db.prisma.financeReceivable.findFirst({ where: { provider: 'ASAAS', externalId: 'pay-ext-5' } }))?.status,
      ).toBe('RECEBIDO');
    });

    it('PaymentFailed vencido cria INADIMPLENTE + ReceivableOverdue', async () => {
      const out = await svc.handleEnvelope(
        envelope({
          eventId: 'evt-f6',
          type: 'PaymentFailed',
          payload: { provider: 'ASAAS', externalId: 'pay-ext-6', amountCents: 500, dueDate: '2026-10-01T00:00:00.000Z' },
        }),
      );

      expect(out.status).toBe('applied');
      expect(
        (await db.prisma.financeReceivable.findFirst({ where: { provider: 'ASAAS', externalId: 'pay-ext-6' } }))?.status,
      ).toBe('INADIMPLENTE');
      expect((await outbox()).map((o) => o.type)).toEqual(['ReceivableOverdue']);
    });
  });

  describe('RefundCompleted parcial vs total', () => {
    it('parcial (400/1000): Payable PAGO + EXPENSE 400 + PARTIALLY_REFUNDED', async () => {
      const out = await svc.handleEnvelope(
        envelope({
          eventId: 'evt-r1',
          type: 'RefundCompleted',
          payload: {
            refundId: 'ref-1', paymentExternalId: 'pay-ext-1', externalId: 'ref-ext-1',
            amountCents: 400, paymentAmountCents: 1000, refundedTotalCents: 400,
          },
        }),
      );

      expect(out.status).toBe('applied');
      expect(
        (await db.prisma.financePayable.findFirst({ where: { provider: 'ASAAS', externalId: 'ref-ext-1' } }))?.status,
      ).toBe('PAGO');
      const rows = await txns();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: 'EXPENSE', amountCents: 400 });
      const posted = (await outbox()).find((o) => o.type === 'FinanceTransactionPosted');
      const payload = posted?.payload as Record<string, unknown>;
      expect(payload.refundClassification).toBe('PARTIALLY_REFUNDED');
      expect(payload.billingTodo).toBe('Payment→PARTIALLY_REFUNDED');
    });

    it('total (1000/1000): REFUNDED (alias de tópico também roteia)', async () => {
      await svc.handleEnvelope(
        envelope({
          eventId: 'evt-r2',
          type: 'billing.refund.completed.v1',
          payload: {
            refundId: 'ref-2', externalId: 'ref-ext-2',
            amountCents: 1000, paymentAmountCents: 1000, refundedTotalCents: 1000,
          },
        }),
      );

      const posted = (await outbox()).find((o) => o.type === 'FinanceTransactionPosted');
      expect((posted?.payload as Record<string, unknown>).refundClassification).toBe('REFUNDED');
    });

    it('replay do mesmo RefundCompleted não duplica EXPENSE', async () => {
      const env = envelope({
        eventId: 'evt-r3',
        type: 'RefundCompleted',
        payload: { refundId: 'ref-3', externalId: 'ref-ext-3', amountCents: 200, paymentAmountCents: 1000 },
      });

      expect((await svc.handleEnvelope(env)).status).toBe('applied');
      expect(await svc.handleEnvelope(env)).toEqual({ status: 'duplicate', eventId: 'evt-r3' });
      expect(await txns()).toHaveLength(1);
      expect(await outbox()).toHaveLength(1);
    });
  });

  describe('projeção e tipos desconhecidos', () => {
    it('SubscriptionCancelled invalida snapshot + ProjectionRecomputed; repetição vira noop', async () => {
      const out = await svc.handleEnvelope(
        envelope({ eventId: 'evt-s1', type: 'SubscriptionCancelled', payload: { subscriptionId: 'sub-1' } }),
      );

      expect(out.status).toBe('applied');
      const marker = await db.prisma.financeProjectionSnapshot.findFirst({ where: { scope: 'global' } });
      expect(marker?.valid).toBe(false);
      expect((await outbox()).map((o) => o.type)).toEqual(['ProjectionRecomputed']);

      const again = await svc.handleEnvelope(
        envelope({ eventId: 'evt-s2', type: 'SubscriptionCancelled', payload: { subscriptionId: 'sub-1' } }),
      );
      expect(again.status).toBe('noop');
      expect(await outbox()).toHaveLength(1);
    });

    // O UNIQUE global de `scope` saiu (o core precisa de 1 snapshot por
    // PERÍODO), então o marcador arbitra pela PK `id` determinística.
    it('marcador usa id determinístico por namespace e não colide entre namespaces', async () => {
      await svc.handleEnvelope(envelope({ eventId: 'evt-m1', type: 'SubscriptionActivated', payload: {} }));
      await svc.handleEnvelope(
        envelope({ eventId: 'evt-m2', type: 'SubscriptionActivated', payload: { orgId: 'org-1' } }),
      );

      const rows = await db.prisma.financeProjectionSnapshot.findMany();
      expect(rows).toHaveLength(2); // 'global' e 'org:org-1' são namespaces distintos
      const byScope = new Map(rows.map((r) => [r.scope, r]));
      expect(byScope.get('global')?.id).toBe(projectionMarkerIdOf('global'));
      expect(byScope.get('org:org-1')?.id).toBe(projectionMarkerIdOf('org:org-1'));
      // Marcador não tem período → NULL não colide com o composto do core.
      expect(rows.every((r) => r.refDate === null && r.premisesHash === null)).toBe(true);

      // Repetição do mesmo namespace reusa a linha (PK), sem duplicar.
      await svc.handleEnvelope(
        envelope({ eventId: 'evt-m3', type: 'SubscriptionActivated', payload: { orgId: 'org-1' } }),
      );
      expect(await db.prisma.financeProjectionSnapshot.count()).toBe(2);
    });

    it('tipo desconhecido → noop sem DLQ', async () => {
      const out = await svc.handleEnvelope(envelope({ eventId: 'evt-x', type: 'AlgoNovo.v1' }));

      expect(out).toEqual({ status: 'noop', eventId: 'evt-x', reason: 'tipo-desconhecido' });
      expect(await db.prisma.financeFinanceProcessedEvent.count()).toBe(0);
    });
  });
});

describe('finance — transições puras e fila', () => {
  it('normalizeFinanceTopic cobre aliases do relay billing', () => {
    expect(normalizeFinanceTopic('PaymentConfirmed')).toBe('PaymentConfirmed');
    expect(normalizeFinanceTopic('billing.payment.confirmed.v1')).toBe('PaymentConfirmed');
    expect(normalizeFinanceTopic('SubscriptionCancelled')).toBe('SubscriptionCancelled');
    expect(normalizeFinanceTopic('billing.subscription.cancelled.v1')).toBe('SubscriptionCancelled');
    expect(normalizeFinanceTopic('DepositConfirmed')).toBeNull();
  });

  it('classifyRefund parcial vs total', () => {
    expect(classifyRefund({ refundAmountCents: 400, paymentAmountCents: 1000 })).toBe('PARTIALLY_REFUNDED');
    expect(classifyRefund({ refundAmountCents: 1000, paymentAmountCents: 1000 })).toBe('REFUNDED');
    expect(classifyRefund({ refundAmountCents: 700 })).toBe('REFUNDED');
  });

  it('shouldApplyFinanceEvent nunca regride terminal', () => {
    expect(shouldApplyFinanceEvent({ currentStatus: 'RECEBIDO' }).apply).toBe(false);
    expect(shouldApplyFinanceEvent({ currentStatus: 'PAGO' }).apply).toBe(false);
    expect(
      shouldApplyFinanceEvent({ currentStatus: 'PENDENTE', currentVersion: 5, incomingVersion: 3 }).apply,
    ).toBe(false);
    expect(
      shouldApplyFinanceEvent({ currentStatus: 'PENDENTE', currentVersion: 2, incomingVersion: 3 }).apply,
    ).toBe(true);
  });

  it('financeSyncJobOptions usa jobId=eventId (PROJECT.md §5)', () => {
    const opts = financeSyncJobOptions('evt-abc');
    expect(opts.jobId).toBe('evt-abc');
    expect(opts.attempts).toBe(5);
  });
});
