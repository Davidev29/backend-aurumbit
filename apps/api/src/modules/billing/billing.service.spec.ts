import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { BillingService } from './billing.service';

// Integração real com SQLite (Prisma): sem mock de SQL.
jest.setTimeout(30_000);

describe('BillingService (SQLite real)', () => {
  let db: TestDb;
  let svc: BillingService;
  let seq = 0;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new BillingService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    // Ordem respeita as FKs (filhos primeiro).
    await db.prisma.billingOutboxEvent.deleteMany();
    await db.prisma.billingRefund.deleteMany();
    await db.prisma.billingPayment.deleteMany();
    await db.prisma.billingInvoice.deleteMany();
    await db.prisma.billingSubscription.deleteMany();
    await db.prisma.billingCustomer.deleteMany();
  });

  function seedCustomer(over: Partial<Prisma.BillingCustomerUncheckedCreateInput> = {}) {
    seq += 1;
    return db.prisma.billingCustomer.create({
      data: { userId: `user-${seq}`, name: 'Titular', email: `t${seq}@example.com`, ...over },
    });
  }

  async function seedInvoice(over: Partial<Prisma.BillingInvoiceUncheckedCreateInput> = {}) {
    seq += 1;
    const customerId = over.customerId ?? (await seedCustomer()).id;
    return db.prisma.billingInvoice.create({
      data: {
        id: `inv-${seq}`,
        number: `INV-2026-${String(seq).padStart(6, '0')}`,
        customerId,
        status: 'DRAFT',
        amountCents: 1000,
        dueDate: new Date('2026-11-10T00:00:00Z'),
        ...over,
      },
    });
  }

  function seedPayment(over: Partial<Prisma.BillingPaymentUncheckedCreateInput> = {}) {
    seq += 1;
    return db.prisma.billingPayment.create({
      data: {
        id: `pay-${seq}`,
        provider: 'ASAAS',
        externalId: `ext-${seq}`,
        customerId: 'cust-1',
        amountCents: 1000,
        status: 'PENDING',
        idempotencyKey: `key-${seq}`,
        ...over,
      },
    });
  }

  async function seedSubscription(over: Partial<Prisma.BillingSubscriptionUncheckedCreateInput> = {}) {
    seq += 1;
    const customerId = over.customerId ?? (await seedCustomer()).id;
    return db.prisma.billingSubscription.create({
      data: {
        id: `sub-${seq}`,
        customerId,
        status: 'DRAFT',
        idempotencyKey: `sub-key-${seq}`,
        ...over,
      },
    });
  }

  async function outbox() {
    return db.prisma.billingOutboxEvent.findMany({ orderBy: { createdAt: 'asc' } });
  }

  describe('Customer espelho', () => {
    it('syncCustomer: upsert por userId; campo ausente preserva o atual (COALESCE)', async () => {
      const first = await svc.syncCustomer({
        userId: 'user-1',
        asaasCustomerId: 'asaas-1',
        name: 'Nome Original',
        email: 'a@example.com',
      });
      const second = await svc.syncCustomer({ userId: 'user-1', name: 'Nome Novo' });
      expect(second.id).toBe(first.id);
      expect(second.asaasCustomerId).toBe('asaas-1');
      expect(second.name).toBe('Nome Novo');
      expect(second.email).toBe('a@example.com');
      expect(await db.prisma.billingCustomer.count()).toBe(1);
    });

    it('syncCustomer: asaasCustomerId de outro titular → 409', async () => {
      await svc.syncCustomer({ userId: 'user-1', asaasCustomerId: 'asaas-1' });
      await expect(
        svc.syncCustomer({ userId: 'user-2', asaasCustomerId: 'asaas-1' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('idempotência (replay não duplica)', () => {
    it('registerPayment: replay do mesmo externalId retorna o existente sem duplicar', async () => {
      const first = await svc.registerPayment(
        { provider: 'ASAAS', externalId: 'ext-1', customerId: 'cust-1', amountCents: 1000 },
        'key-1',
      );
      const replay = await svc.registerPayment(
        { provider: 'ASAAS', externalId: 'ext-1', customerId: 'cust-1', amountCents: 1000 },
        'key-outra',
      );
      expect(replay.id).toBe(first.id);
      expect(await db.prisma.billingPayment.count()).toBe(1);
      expect(await outbox()).toHaveLength(0);
    });

    it('createSubscription: replay da mesma Idempotency-Key retorna sem INSERT', async () => {
      const customer = await seedCustomer();
      const first = await svc.createSubscription({ customerId: customer.id }, 'sub-key');
      const replay = await svc.createSubscription({ customerId: customer.id }, 'sub-key');
      expect(replay.id).toBe(first.id);
      expect(await db.prisma.billingSubscription.count()).toBe(1);
    });

    it('confirmPayment replay (já CONFIRMED) retorna sem UPDATE nem outbox', async () => {
      const paidAt = new Date('2026-10-10T00:00:00Z');
      const pay = await seedPayment({ status: 'CONFIRMED', paidAt });
      const out = await svc.confirmPayment(pay.id, {
        amountCents: pay.amountCents,
        paidAt: paidAt.toISOString(),
      });
      expect((out as { status: string }).status).toBe('CONFIRMED');
      expect(await outbox()).toHaveLength(0);
    });
  });

  describe('transição ilegal → 422 + alerta, sem sobrescrever', () => {
    it('cancelInvoice em PAID → 422 e nenhum UPDATE', async () => {
      const inv = await seedInvoice({ status: 'PAID' });
      await expect(
        svc.cancelInvoice(inv.id, { reason: 'motivo valido aqui' }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      const after = await db.prisma.billingInvoice.findUniqueOrThrow({ where: { id: inv.id } });
      expect(after.status).toBe('PAID');
      expect(await outbox()).toHaveLength(0);
    });

    it('confirmPayment com valor divergente → 422 sem UPDATE', async () => {
      const pay = await seedPayment({ amountCents: 1000 });
      await expect(
        svc.confirmPayment(pay.id, { amountCents: 9999, paidAt: '2026-10-10T00:00:00.000Z' }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      const after = await db.prisma.billingPayment.findUniqueOrThrow({ where: { id: pay.id } });
      expect(after.status).toBe('PENDING');
      expect(await outbox()).toHaveLength(0);
    });

    it('createRefund em pagamento não-CONFIRMED → 422', async () => {
      const pay = await seedPayment({ status: 'PENDING' });
      await expect(svc.createRefund(pay.id, { amountCents: 1000 })).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(await db.prisma.billingRefund.count()).toBe(0);
    });
  });

  describe('hook PaymentConfirmed emite outbox', () => {
    it('CONFIRMED + fatura PENDING→PAID na mesma transação + outbox (eventId de 3 segmentos)', async () => {
      const customer = await seedCustomer();
      const inv = await seedInvoice({ customerId: customer.id, status: 'PENDING' });
      const pay = await seedPayment({ invoiceId: inv.id, amountCents: 1000 });
      const out = (await svc.confirmPayment(pay.id, {
        amountCents: 1000,
        paidAt: '2026-10-10T00:00:00.000Z',
      })) as { payment: { status: string }; invoice: { status: string } | null };

      expect(out.payment.status).toBe('CONFIRMED');
      expect(out.invoice?.status).toBe('PAID');
      const paidInvoice = await db.prisma.billingInvoice.findUniqueOrThrow({ where: { id: inv.id } });
      expect(paidInvoice.status).toBe('PAID');
      expect(paidInvoice.paidAt?.toISOString()).toBe('2026-10-10T00:00:00.000Z');

      const events = await outbox();
      expect(events).toHaveLength(1);
      expect(events[0]!.type).toBe('billing.payment.confirmed.v1');
      expect(events[0]!.aggregate).toBe('Payment');
      expect(events[0]!.aggregateId).toBe(pay.id);
      // eventId determinístico: prefixo próprio (não colide com `recon:`),
      // 3 segmentos do formato canônico `jobId = eventId` do relay.
      expect(events[0]!.eventId).toBe(`billing:payment-confirmed:${pay.id}`);
      expect(events[0]!.eventId.startsWith('recon:')).toBe(false);
      expect(events[0]!.eventId.split(':')).toHaveLength(3);
    });

    it('evento fora de ordem (version antiga) não sobrescreve', async () => {
      const pay = await seedPayment({ status: 'AWAITING', version: 5 });
      const out = await svc.confirmPayment(pay.id, {
        amountCents: pay.amountCents,
        paidAt: '2026-10-10T00:00:00.000Z',
        version: 3,
      });
      expect((out as { status: string }).status).toBe('AWAITING');
      const after = await db.prisma.billingPayment.findUniqueOrThrow({ where: { id: pay.id } });
      expect(after.status).toBe('AWAITING');
      expect(after.version).toBe(5);
      expect(await outbox()).toHaveLength(0);
    });
  });

  describe('concorrência: 1 PaymentConfirmed por pagamento', () => {
    it('confirmPayment duplicado concorrente → 1 linha CONFIRMED, 1 PaymentConfirmed no outbox', async () => {
      const pay = await seedPayment({ status: 'PENDING' });
      const dto = { amountCents: pay.amountCents, paidAt: '2026-10-10T00:00:00.000Z' };
      const [a, b] = await Promise.all([svc.confirmPayment(pay.id, dto), svc.confirmPayment(pay.id, dto)]);

      const after = await db.prisma.billingPayment.findUniqueOrThrow({ where: { id: pay.id } });
      expect(after.status).toBe('CONFIRMED');
      expect(await outbox()).toHaveLength(1);
      for (const out of [a, b]) {
        const status = 'payment' in out ? out.payment.status : out.status;
        expect(status).toBe('CONFIRMED'); // perdedor devolve replay, não 500
      }
    });
  });

  describe('refund', () => {
    it('cria refund + outbox; replay pela idempotencyKey não duplica', async () => {
      const pay = await seedPayment({ status: 'CONFIRMED' });
      const first = await svc.createRefund(pay.id, { amountCents: 500, reason: 'motivo' }, 'ref-key');
      const replay = await svc.createRefund(pay.id, { amountCents: 500, reason: 'motivo' }, 'ref-key');
      expect(replay.id).toBe(first.id);
      expect(await db.prisma.billingRefund.count()).toBe(1);
      const events = await outbox();
      expect(events).toHaveLength(1);
      expect(events[0]!.type).toBe('RefundRequested');
      expect(events[0]!.aggregateId).toBe(first.id);
    });
  });

  describe('Fase 8 comercial (billingInterval + checkout)', () => {
    const order = (over: Record<string, unknown> = {}) => ({
      orderId: 'ord-1',
      customerId: 'cust-1',
      productId: 'prod-base',
      planRef: 'AURUM_BASE_YEAR',
      billingInterval: 'YEAR',
      amountCents: 119900,
      ...over,
    });

    it.each([['MONTH'], ['YEAR'], ['ONE_TIME']])(
      'checkout %s: invoice carrega billingInterval',
      async (interval) => {
        const customer = await seedCustomer();
        const out = await svc.createCheckoutOrder(
          order({ orderId: `ord-${interval}`, customerId: customer.id, billingInterval: interval }),
        );
        expect(out.status).toBe('PENDING');
        expect(out.billingInterval).toBe(interval);
        const inv = await db.prisma.billingInvoice.findUniqueOrThrow({
          where: { orderId: `ord-${interval}` },
        });
        expect(inv.billingInterval).toBe(interval);
        expect(inv.status).toBe('PENDING');
      },
    );

    it('checkout com intervalo inválido → 400 sem tocar no banco', async () => {
      const customer = await seedCustomer();
      await expect(
        svc.createCheckoutOrder(order({ customerId: customer.id, billingInterval: 'WEEK' })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(await db.prisma.billingInvoice.count()).toBe(0);
    });

    it('checkout replay (mesmo orderId) retorna a sessão sem nova fatura', async () => {
      const customer = await seedCustomer();
      const input = order({ customerId: customer.id, billingInterval: 'ONE_TIME' });
      const first = await svc.createCheckoutOrder(input);
      const second = await svc.createCheckoutOrder(input);
      expect(second.invoiceId).toBe(first.invoiceId);
      expect(await db.prisma.billingInvoice.count()).toBe(1);
    });

    it('createSubscription com intervalo inválido → 400 sem linha', async () => {
      const customer = await seedCustomer();
      await expect(
        svc.createSubscription({ customerId: customer.id, billingInterval: 'SEMANAL' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(await db.prisma.billingSubscription.count()).toBe(0);
    });

    it('getCheckoutOrder PAID quando há payment CONFIRMED', async () => {
      const customer = await seedCustomer();
      const inv = await seedInvoice({
        customerId: customer.id,
        status: 'PENDING',
        orderId: 'ord-1',
        billingInterval: 'MONTH',
      });
      await seedPayment({ invoiceId: inv.id, status: 'CONFIRMED', paidAt: new Date() });
      const out = await svc.getCheckoutOrder('ord-1');
      expect(out.status).toBe('PAID');
      expect(out.payments).toHaveLength(1);
    });
  });
});
