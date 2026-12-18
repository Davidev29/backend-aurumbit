import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { FinanceAutomationService } from './finance-automation.service';
import { FinanceNotificationsService } from './finance-notifications.service';
import { FinanceService } from './finance.service';

// Integração real com SQLite/Prisma para o estado da automação (jobs,
// títulos, notificações) e serviços reais de Finance/Notifications. Só o
// provider externo (Asaas) e o audit são fakes — nenhum mock de SQL.
jest.setTimeout(30_000);

const ORG = 'org-1';
const LINE47 = '00190000090275928800021932978170187890000005000';

const EXPENSE = {
  supplier: 'Energia S.A.',
  amountCents: 5000,
  dueDate: '2099-01-10T00:00:00.000Z',
  barcode: LINE47,
  payViaAsaas: true,
};

describe('FinanceAutomationService (SQLite real)', () => {
  let db: TestDb;
  let svc: FinanceAutomationService;
  let provider: {
    createBillPayment: jest.Mock;
    createCharge: jest.Mock;
    getChargeIdentificationField: jest.Mock;
  };
  let audit: { emit: jest.Mock };

  beforeAll(async () => {
    db = await createTestDb();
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

    provider = {
      createBillPayment: jest.fn(async () => ({ id: 'bill-1', status: 'SCHEDULED' })),
      createCharge: jest.fn(async () => ({ id: 'pay_1', status: 'PENDING' })),
      getChargeIdentificationField: jest.fn(async () => ({
        identificationField: LINE47,
        barCode: null,
        nossoNumero: null,
      })),
    };
    audit = { emit: jest.fn(() => ({ id: 'aud-1' })) };
    svc = new FinanceAutomationService(
      db.prisma,
      new FinanceService(db.prisma),
      new FinanceNotificationsService(db.prisma),
      provider as never,
      audit as never,
    );
  });

  function payable(over: Partial<Prisma.FinancePayableUncheckedCreateInput> = {}) {
    return db.prisma.financePayable.create({
      data: {
        orgId: ORG,
        sourceType: 'SUPPLIER',
        sourceId: `manual:${randomUUID()}`,
        amountCents: 5000,
        dueDate: new Date('2099-01-10T00:00:00Z'),
        status: 'PREVISTO',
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
        amountCents: 14990,
        dueDate: new Date('2099-02-10T00:00:00Z'),
        status: 'PENDENTE',
        ...over,
      },
    });
  }

  function job(over: Partial<Prisma.FinanceFinanceAutomationJobUncheckedCreateInput> = {}) {
    return db.prisma.financeFinanceAutomationJob.create({
      data: {
        id: randomUUID(),
        idempotencyKey: `key-${randomUUID()}`,
        orgId: ORG,
        kind: 'BILL_PAY',
        provider: 'ASAAS',
        status: 'QUEUED',
        attempts: 0,
        ...over,
      },
    });
  }

  const jobByKey = (key: string) =>
    db.prisma.financeFinanceAutomationJob.findUniqueOrThrow({ where: { idempotencyKey: key } });

  const notificationByEvent = (eventId: string) =>
    db.prisma.financeFinanceNotification.findUniqueOrThrow({ where: { eventId } });

  describe('despesas', () => {
    it('replay pela mesma chave retorna sem recriar nem rechamar o provider', async () => {
      const pay = await payable({ id: 'pay-1', sourceId: 'expense:key-12345678' });
      await job({ idempotencyKey: 'key-12345678', kind: 'BILL_PAY', payableId: pay.id, status: 'SCHEDULED', externalId: 'bill-1' });

      const out = await svc.createExpense(ORG, EXPENSE as never, 'key-12345678');

      expect(out.duplicate).toBe(true);
      expect(out.viaAsaas).toBe(true);
      expect(provider.createBillPayment).not.toHaveBeenCalled();
      expect(await db.prisma.financePayable.count()).toBe(1);
      expect(await db.prisma.financeFinanceAutomationJob.count()).toBe(1);
    });

    it('despesa futura agenda via Asaas + notifica (sem tocar em saldo)', async () => {
      const out = await svc.createExpense(ORG, EXPENSE as never, 'key-12345678');

      expect(out.duplicate).toBe(false);
      expect(out.viaAsaas).toBe(true);
      expect(provider.createBillPayment).toHaveBeenCalledTimes(1);
      const j = await jobByKey('key-12345678');
      expect(j.status).toBe('SCHEDULED');
      expect(j.externalId).toBe('bill-1');
      const pay = await db.prisma.financePayable.findFirstOrThrow({ where: { sourceId: 'expense:key-12345678' } });
      expect(pay.provider).toBe('ASAAS');
      expect(pay.externalId).toBe('bill-1');
      expect((await notificationByEvent('finance:bill-pay:key-12345678')).kind).toBe('BILL_SCHEDULED');
      expect(await db.prisma.financeFinancialTransaction.count()).toBe(0);
    });

    it('barcode inválido → 422 antes de qualquer escrita', async () => {
      await expect(
        svc.createExpense(ORG, { ...EXPENSE, barcode: '123' } as never, 'key-12345678'),
      ).rejects.toThrow(/código de barras|44/);

      expect(provider.createBillPayment).not.toHaveBeenCalled();
      expect(await db.prisma.financePayable.count()).toBe(0);
      expect(await db.prisma.financeFinanceAutomationJob.count()).toBe(0);
    });

    it('barcode fora do Bill Payments → fallback manual (CANCELED + WARN, sem throw)', async () => {
      // Barra 44 (exemplo docs Asaas) cai no fallback — Bill Payments opera
      // por linha digitável (47/48).
      const bar44 = '00191878900000050000000002759288002193297817';
      const out = await svc.createExpense(
        ORG,
        { supplier: 'X', amountCents: 100, dueDate: '2099-01-10T00:00:00.000Z', barcode: bar44, payViaAsaas: true } as never,
        'key-12345678',
      );

      expect(out.viaAsaas).toBe(false);
      expect((await jobByKey('key-12345678')).status).toBe('CANCELED');
      const notif = await notificationByEvent('finance:expense.unsupported:key-12345678');
      expect(notif.severity).toBe('WARN');
    });

    it('falha transitória → FAILED + notifica ERROR + throw p/ retry', async () => {
      provider.createBillPayment.mockRejectedValueOnce(new Error('Asaas POST /billPayments → HTTP 503 (retry)'));

      await expect(svc.createExpense(ORG, EXPENSE as never, 'key-12345678')).rejects.toThrow(/503/);

      const j = await jobByKey('key-12345678');
      expect(j.status).toBe('FAILED');
      expect(j.lastError).toContain('503');
      const notif = await notificationByEvent('finance:bill-pay.failed:key-12345678');
      expect(notif.kind).toBe('BILL_PAY_FAILED');
      expect(notif.severity).toBe('ERROR');
    });
  });

  describe('receitas automáticas', () => {
    it('emite cobrança Asaas + retorna linha digitável + notifica', async () => {
      const out = await svc.createReceivableAuto(
        ORG,
        {
          customerName: 'Alice',
          asaasCustomerId: 'cus_1',
          amountCents: 14990,
          dueDate: '2099-02-10T00:00:00.000Z',
          billingType: 'BOLETO',
        } as never,
        'key-87654321',
      );

      expect(out.duplicate).toBe(false);
      expect(out.chargeId).toBe('pay_1');
      expect(out.identificationField).toBe(LINE47);
      expect(provider.createCharge).toHaveBeenCalledTimes(1);
      const j = await jobByKey('key-87654321');
      expect(j.kind).toBe('AUTO_CHARGE');
      expect(j.status).toBe('DONE');
      expect(j.externalId).toBe('pay_1');
      const rec = await db.prisma.financeReceivable.findFirstOrThrow({ where: { sourceId: 'auto-charge:key-87654321' } });
      expect(rec.provider).toBe('ASAAS');
      expect(rec.externalId).toBe('pay_1');
      expect((await notificationByEvent('finance:auto-charge:key-87654321')).kind).toBe('CHARGE_ISSUED');
    });

    it('replay não recobra', async () => {
      const rec = await receivable({ id: 'rec-1' });
      await job({ idempotencyKey: 'key-87654321', kind: 'AUTO_CHARGE', receivableId: rec.id, status: 'DONE', externalId: 'pay_1' });

      const out = await svc.createReceivableAuto(
        ORG,
        { customerName: 'A', asaasCustomerId: 'cus_1', amountCents: 100, dueDate: '2099-01-01T00:00:00.000Z' } as never,
        'key-87654321',
      );

      expect(out.duplicate).toBe(true);
      expect(provider.createCharge).not.toHaveBeenCalled();
      expect(await db.prisma.financeReceivable.count()).toBe(1);
    });
  });

  describe('replay interno (worker)', () => {
    it('replayBillPay em job DONE → duplicate sem rechamar o provider', async () => {
      const pay = await payable();
      await job({ idempotencyKey: 'key-12345678', payableId: pay.id, status: 'DONE', externalId: 'bill-1' });

      const out = await svc.replayBillPay(ORG, { idempotencyKey: 'key-12345678' });

      expect(out.duplicate).toBe(true);
      expect(provider.createBillPayment).not.toHaveBeenCalled();
    });

    it('replayBillPay em job FAILED reexecuta com o payload do job-data', async () => {
      const pay = await payable();
      await job({ idempotencyKey: 'key-12345678', payableId: pay.id, status: 'FAILED', lastError: 'HTTP 503' });
      provider.createBillPayment.mockResolvedValueOnce({ id: 'bill-9', status: 'SCHEDULED' });

      const out = await svc.replayBillPay(ORG, {
        idempotencyKey: 'key-12345678',
        barcode: LINE47,
        scheduleDate: '2099-03-10',
      });

      expect(out.duplicate).toBe(false);
      expect(out.job.externalId).toBe('bill-9');
      expect(provider.createBillPayment).toHaveBeenCalledTimes(1);
      expect((await jobByKey('key-12345678')).status).toBe('SCHEDULED');
    });

    it('replayBillPay sem job → 400 (poison p/ DLQ, sem retry)', async () => {
      await expect(svc.replayBillPay(ORG, { idempotencyKey: 'key-00000000' })).rejects.toThrow(/não encontrado/);
      expect(provider.createBillPayment).not.toHaveBeenCalled();
    });

    it('replayAutoCharge em job DONE → duplicate sem recobrar', async () => {
      const rec = await receivable();
      await job({ idempotencyKey: 'key-87654321', kind: 'AUTO_CHARGE', receivableId: rec.id, status: 'DONE', externalId: 'pay_1' });

      const out = await svc.replayAutoCharge(ORG, { idempotencyKey: 'key-87654321' });

      expect(out.duplicate).toBe(true);
      expect(provider.createCharge).not.toHaveBeenCalled();
    });

    it('concorrência (duplo clique): só um executor chama o provider', async () => {
      // Título já existente (replay pela origem) para a corrida ficar no
      // claim do job/CAS, que é o alvo.
      await payable({ sourceId: 'expense:key-race-1234' });
      const req = { ...EXPENSE } as never;

      const [a, b] = await Promise.all([
        svc.createExpense(ORG, req, 'key-race-1234'),
        svc.createExpense(ORG, req, 'key-race-1234'),
      ]);

      expect(provider.createBillPayment).toHaveBeenCalledTimes(1);
      expect([a.duplicate, b.duplicate].filter(Boolean)).toHaveLength(1);
      expect(await db.prisma.financeFinanceAutomationJob.count()).toBe(1);
      expect(await db.prisma.financePayable.count()).toBe(1);
    });
  });
});
