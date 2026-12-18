import { UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { FinanceService } from './finance.service';

// Integração real com SQLite/Prisma: sem mock de SQL. As regras cobertas
// continuam as mesmas: replay idempotente, saldo só via Transaction na
// mesma txn da baixa, guarda de concorrência e Idempotency-Key.
jest.setTimeout(30_000);

const ORG = 'org-1';

describe('FinanceService (SQLite real)', () => {
  let db: TestDb;
  let svc: FinanceService;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new FinanceService(db.prisma);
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

  function account(over: Partial<Prisma.FinanceFinancialAccountUncheckedCreateInput> = {}) {
    return db.prisma.financeFinancialAccount.create({
      data: { orgId: ORG, code: 'CAIXA', name: 'Caixa', type: 'CASH', balanceCents: 10_000, active: true, ...over },
    });
  }

  function category(
    type: 'INCOME' | 'EXPENSE',
    over: Partial<Prisma.FinanceFinancialCategoryUncheckedCreateInput> = {},
  ) {
    return db.prisma.financeFinancialCategory.create({
      data: {
        orgId: ORG,
        code: type === 'INCOME' ? 'MENSALIDADE' : 'FORNECEDOR',
        name: type === 'INCOME' ? 'Mensalidade' : 'Fornecedor',
        type,
        ...over,
      },
    });
  }

  function receivable(over: Partial<Prisma.FinanceReceivableUncheckedCreateInput> = {}) {
    return db.prisma.financeReceivable.create({
      data: {
        orgId: ORG,
        sourceType: 'MANUAL',
        sourceId: `manual:${randomUUID()}`,
        amountCents: 5_000,
        dueDate: new Date('2026-11-10T00:00:00Z'),
        status: 'PENDENTE',
        ...over,
      },
    });
  }

  function payable(over: Partial<Prisma.FinancePayableUncheckedCreateInput> = {}) {
    return db.prisma.financePayable.create({
      data: {
        orgId: ORG,
        sourceType: 'MANUAL',
        sourceId: `manual:${randomUUID()}`,
        amountCents: 2_000,
        dueDate: new Date('2026-11-10T00:00:00Z'),
        status: 'PENDENTE',
        ...over,
      },
    });
  }

  function transaction(over: Partial<Prisma.FinanceFinancialTransactionUncheckedCreateInput> = {}) {
    return db.prisma.financeFinancialTransaction.create({
      data: { orgId: ORG, kind: 'INCOME', amountCents: 5_000, ...over },
    });
  }

  describe('baixa idempotente', () => {
    it('markReceived replay (já RECEBIDO) retorna sem nova Transaction/outbox', async () => {
      const acc = await account();
      const rec = await receivable({ status: 'RECEBIDO', accountId: acc.id });
      const txn = await transaction({ receivableId: rec.id, idempotencyKey: 'key-old' });

      const out = await svc.markReceived(ORG, rec.id, { accountId: acc.id }, 'key-recv-replay');

      expect(out.receivable?.status).toBe('RECEBIDO');
      expect(out.transaction?.id).toBe(txn.id);
      expect(await db.prisma.financeFinancialTransaction.count()).toBe(1);
      expect(await db.prisma.financeFinanceOutbox.count()).toBe(0);
      expect((await db.prisma.financeFinancialAccount.findUniqueOrThrow({ where: { id: acc.id } })).balanceCents).toBe(
        10_000,
      );
    });

    it('markReceived replay pelo mesmo idempotencyKey retorna sem duplicar', async () => {
      const acc = await account();
      const rec = await receivable();
      const txn = await transaction({ receivableId: rec.id, idempotencyKey: 'key-replay' });

      const out = await svc.markReceived(ORG, rec.id, { accountId: acc.id }, 'key-replay');

      expect(out.transaction?.id).toBe(txn.id);
      expect(await db.prisma.financeFinancialTransaction.count()).toBe(1);
      expect(await db.prisma.financeFinanceOutbox.count()).toBe(0);
      // Replay retorna antes de tocar o título.
      expect((await db.prisma.financeReceivable.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe('PENDENTE');
    });

    it('markReceived feliz: RECEBIDO + Transaction INCOME + saldo += valor + outbox na mesma txn', async () => {
      const acc = await account({ balanceCents: 10_000 });
      const cat = await category('INCOME');
      const rec = await receivable({ categoryId: cat.id });

      const out = await svc.markReceived(ORG, rec.id, { accountId: acc.id }, 'key-recv-happy');

      expect(out.receivable?.status).toBe('RECEBIDO');
      expect(out.receivable?.accountId).toBe(acc.id);
      expect(out.transaction?.kind).toBe('INCOME');
      expect(out.transaction?.amountCents).toBe(5_000);
      expect(out.transaction?.idempotencyKey).toBe('key-recv-happy');
      expect((await db.prisma.financeFinancialAccount.findUniqueOrThrow({ where: { id: acc.id } })).balanceCents).toBe(
        15_000,
      );
      const outbox = await db.prisma.financeFinanceOutbox.findMany();
      expect(outbox).toHaveLength(1);
      expect(outbox[0].type).toBe('finance.receivable.received.v1');
      expect((outbox[0].payload as { amountCents: number }).amountCents).toBe(5_000);
    });

    it('markPaid feliz: PAGO + Transaction EXPENSE + saldo -= valor + outbox', async () => {
      const acc = await account({ balanceCents: 10_000 });
      const cat = await category('EXPENSE');
      const pay = await payable({ categoryId: cat.id });

      const out = await svc.markPaid(ORG, pay.id, { accountId: acc.id }, 'key-paid-happy');

      expect(out.payable?.status).toBe('PAGO');
      expect(out.transaction?.kind).toBe('EXPENSE');
      expect(out.transaction?.amountCents).toBe(2_000);
      expect((await db.prisma.financeFinancialAccount.findUniqueOrThrow({ where: { id: acc.id } })).balanceCents).toBe(
        8_000,
      );
      const outbox = await db.prisma.financeFinanceOutbox.findMany();
      expect(outbox.map((o) => o.type)).toEqual(['finance.payable.paid.v1']);
    });
  });

  describe('transição ilegal → 422, sem sobrescrever', () => {
    it('markReceived em CANCELADO → 422 sem Transaction nem outbox', async () => {
      const rec = await receivable({ status: 'CANCELADO' });

      await expect(
        svc.markReceived(ORG, rec.id, { accountId: 'acc-x' }, 'key-cancel-1'),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);

      expect((await db.prisma.financeReceivable.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe(
        'CANCELADO',
      );
      expect(await db.prisma.financeFinancialTransaction.count()).toBe(0);
      expect(await db.prisma.financeFinanceOutbox.count()).toBe(0);
    });

    it('markPaid em PENDENTE com conta inativa → 422 sem baixa', async () => {
      const acc = await account({ active: false });
      const pay = await payable();

      await expect(
        svc.markPaid(ORG, pay.id, { accountId: acc.id }, 'key-inativa-1'),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);

      expect(await db.prisma.financeFinancialTransaction.count()).toBe(0);
      expect((await db.prisma.financePayable.findUniqueOrThrow({ where: { id: pay.id } })).status).toBe('PENDENTE');
    });

    it('categoria de tipo errado na baixa → 422', async () => {
      const acc = await account();
      const expense = await category('EXPENSE');
      const rec = await receivable({ categoryId: expense.id });

      await expect(
        svc.markReceived(ORG, rec.id, { accountId: acc.id }, 'key-categoria-1'),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);

      expect(await db.prisma.financeFinancialTransaction.count()).toBe(0);
      expect((await db.prisma.financeReceivable.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe('PENDENTE');
    });
  });

  // D1-1/D1-2 — corrida entre duas requests com chaves de idempotência
  // DIFERENTES (o vetor real: sem header cada retry gerava `randomUUID()`).
  // SQLite serializa escritores e a guarda `status <> '<baixa>'` no WHERE
  // garante que só uma baixa casa; a perdedora devolve o estado vencedor.
  describe('concorrência: baixa única por título', () => {
    it('markReceived concorrente (chaves distintas) → 1 Transaction, saldo 1×, 1 outbox', async () => {
      const acc = await account();
      const rec = await receivable();

      const [a, b] = await Promise.all([
        svc.markReceived(ORG, rec.id, { accountId: acc.id }, 'key-race-a'),
        svc.markReceived(ORG, rec.id, { accountId: acc.id }, 'key-race-b'),
      ]);

      expect(await db.prisma.financeFinancialTransaction.count()).toBe(1);
      expect((await db.prisma.financeFinancialAccount.findUniqueOrThrow({ where: { id: acc.id } })).balanceCents).toBe(
        15_000,
      );
      expect(await db.prisma.financeFinanceOutbox.count()).toBe(1);
      expect(a.receivable?.status).toBe('RECEBIDO');
      expect(b.receivable?.status).toBe('RECEBIDO');
      expect(a.transaction?.id ?? b.transaction?.id).toBeDefined();
    });

    it('markPaid concorrente (chaves distintas) → 1 Transaction, saldo 1×, 1 outbox', async () => {
      const acc = await account();
      const pay = await payable();

      const [a, b] = await Promise.all([
        svc.markPaid(ORG, pay.id, { accountId: acc.id }, 'key-race-c'),
        svc.markPaid(ORG, pay.id, { accountId: acc.id }, 'key-race-d'),
      ]);

      expect(await db.prisma.financeFinancialTransaction.count()).toBe(1);
      expect((await db.prisma.financeFinancialAccount.findUniqueOrThrow({ where: { id: acc.id } })).balanceCents).toBe(
        8_000,
      );
      expect(await db.prisma.financeFinanceOutbox.count()).toBe(1);
      expect(a.payable?.status).toBe('PAGO');
      expect(b.payable?.status).toBe('PAGO');
      expect(a.transaction?.id ?? b.transaction?.id).toBeDefined();
    });
  });

  describe('Idempotency-Key obrigatória (D1-3)', () => {
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
      ['curta', 'abc'],
    ])('markReceived sem chave %s → 400 e nenhuma escrita', async (_label, key) => {
      await expect(svc.markReceived(ORG, 'rec-1', { accountId: 'acc-1' }, key as never)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'IDEMPOTENCY_REQUIRED' }),
      });
      expect(await db.prisma.financeFinancialTransaction.count()).toBe(0);
    });

    it.each([
      ['ausente', undefined],
      ['curta', 'abc'],
    ])('markPaid sem chave %s → 400 e nenhuma escrita', async (_label, key) => {
      await expect(svc.markPaid(ORG, 'pay-1', { accountId: 'acc-1' }, key as never)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'IDEMPOTENCY_REQUIRED' }),
      });
      expect(await db.prisma.financeFinancialTransaction.count()).toBe(0);
    });
  });

  describe('overview agrega previsto/pendente/realizado + inadimplência', () => {
    it('soma por status, net e delinquencyRate (período filtra)', async () => {
      const inPeriod = (day: string) => new Date(`2026-10-${day}T12:00:00Z`);
      await receivable({ status: 'PREVISTO', amountCents: 1_000, dueDate: inPeriod('01') });
      await receivable({ status: 'PENDENTE', amountCents: 2_000, dueDate: inPeriod('02') });
      await receivable({ status: 'RECEBIDO', amountCents: 4_000, dueDate: inPeriod('03') });
      await receivable({ status: 'INADIMPLENTE', amountCents: 3_000, dueDate: inPeriod('04') });
      await receivable({ status: 'CANCELADO', amountCents: 999, dueDate: inPeriod('05') });
      // Fora do período: não entra em nenhum bucket.
      await receivable({ status: 'RECEBIDO', amountCents: 777, dueDate: new Date('2026-12-01T12:00:00Z') });
      await payable({ status: 'PREVISTO', amountCents: 500, dueDate: inPeriod('06') });
      await payable({ status: 'PAGO', amountCents: 1_500, dueDate: inPeriod('07') });
      await account({ balanceCents: 2_500 });

      const out = await svc.overview(ORG, '2026-10-01', '2026-10-31');

      expect(out.receivables).toMatchObject({
        previstoCents: 1_000,
        pendenteCents: 2_000,
        realizadoCents: 4_000,
        inadimplenteCents: 3_000,
        canceladoCents: 999,
        delinquencyRate: 0.3, // 3000 / (1000+2000+4000+3000)
      });
      expect(out.payables).toMatchObject({ previstoCents: 500, realizadoCents: 1_500 });
      expect(out.net).toMatchObject({ previstoCents: 500, realizadoCents: 2_500 });
      expect(out.totalBalanceCents).toBe(2_500);
    });
  });
});
