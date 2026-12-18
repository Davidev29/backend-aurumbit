import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { BillingService } from './billing.service';

// Leituras paginadas do Billing: integração real com SQLite (Prisma), sem mock.
jest.setTimeout(30_000);

describe('BillingService leituras (SQLite real)', () => {
  let db: TestDb;
  let svc: BillingService;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new BillingService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.billingRefund.deleteMany();
    await db.prisma.billingPayment.deleteMany();
    await db.prisma.billingInvoice.deleteMany();
    await db.prisma.billingSubscription.deleteMany();
    await db.prisma.billingCustomer.deleteMany();
  });

  async function seedCustomer() {
    return db.prisma.billingCustomer.create({
      data: { userId: `user-${Math.random().toString(16).slice(2)}` },
    });
  }

  async function seedInvoice(over: Partial<Prisma.BillingInvoiceUncheckedCreateInput> = {}) {
    const customerId = over.customerId ?? (await seedCustomer()).id;
    const id = over.id ?? `inv-${Math.random().toString(16).slice(2)}`;
    return db.prisma.billingInvoice.create({
      data: {
        id,
        number: `INV-2026-${id.slice(-6).padStart(6, '0')}`,
        customerId,
        status: 'DRAFT',
        amountCents: 1000,
        dueDate: new Date('2026-11-10T00:00:00Z'),
        createdAt: new Date('2026-10-01T00:00:00Z'),
        ...over,
      },
    });
  }

  async function seedSubscription(over: Partial<Prisma.BillingSubscriptionUncheckedCreateInput> = {}) {
    const customerId = over.customerId ?? (await seedCustomer()).id;
    const id = over.id ?? `sub-${Math.random().toString(16).slice(2)}`;
    return db.prisma.billingSubscription.create({
      data: {
        id,
        customerId,
        status: 'DRAFT',
        idempotencyKey: `sub-key-${id}`,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        ...over,
      },
    });
  }

  describe('listInvoices', () => {
    it('lista vazia → { data: [], meta: { nextCursor: null, limit } }', async () => {
      await expect(svc.listInvoices({})).resolves.toEqual({
        data: [],
        meta: { nextCursor: null, limit: 20 },
      });
    });

    it('aplica filtros status + dueFrom/dueTo', async () => {
      await seedInvoice({ id: 'inv-alvo', status: 'PENDING', dueDate: new Date('2026-11-10T00:00:00Z') });
      await seedInvoice({ id: 'inv-fora', status: 'PAID', dueDate: new Date('2026-11-20T00:00:00Z') });
      await seedInvoice({ id: 'inv-depois', status: 'PENDING', dueDate: new Date('2026-12-01T00:00:00Z') });

      const out = await svc.listInvoices({
        status: 'PENDING',
        dueFrom: '2026-11-01',
        dueTo: '2026-11-30',
        limit: 5,
      });
      expect((out.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['inv-alvo']);
      expect(out.meta).toEqual({ nextCursor: null, limit: 5 });
    });

    it('cursor = id opaco: keyset (createdAt,id), sem offset; sonda limit+1 ancora nextCursor', async () => {
      const at = new Date('2026-10-02T00:00:00Z');
      await seedInvoice({ id: 'inv-a', createdAt: at });
      await seedInvoice({ id: 'inv-b', createdAt: at });
      await seedInvoice({ id: 'inv-c', createdAt: new Date('2026-10-03T00:00:00Z') });

      const all = await svc.listInvoices({ limit: 5000, cursor: 'inv-a' });
      expect(all.meta.limit).toBe(100);
      expect((all.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['inv-b', 'inv-c']);
      expect(all.meta.nextCursor).toBeNull();

      const page = await svc.listInvoices({ limit: 1, cursor: 'inv-a' });
      expect((page.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['inv-b']);
      expect(page.meta).toEqual({ nextCursor: 'inv-b', limit: 1 });
    });

    it('cursor desconhecido recomeça do início', async () => {
      await seedInvoice({ id: 'inv-1' });
      const out = await svc.listInvoices({ cursor: 'inv-fantasma' });
      expect(out.data).toHaveLength(1);
      expect(out.meta.nextCursor).toBeNull();
    });

    it('teto 100: limit acima é grampeado', async () => {
      const out = await svc.listInvoices({ limit: 5000 });
      expect(out.meta.limit).toBe(100);
    });
  });

  describe('listSubscriptions', () => {
    it('lista vazia → envelope com nextCursor null', async () => {
      await expect(svc.listSubscriptions({})).resolves.toEqual({
        data: [],
        meta: { nextCursor: null, limit: 20 },
      });
    });

    it('filtro status + cursor opaco + última fatura enriquecida', async () => {
      const customer = await seedCustomer();
      const t1 = new Date('2026-10-02T00:00:00Z');
      const t2 = new Date('2026-10-03T00:00:00Z');
      const t3 = new Date('2026-10-04T00:00:00Z');
      const subA = await seedSubscription({ id: 'sub-a', customerId: customer.id, status: 'ACTIVE', createdAt: t1 });
      await seedSubscription({ id: 'sub-b', customerId: customer.id, status: 'ACTIVE', createdAt: t2 });
      await seedSubscription({ id: 'sub-d', customerId: customer.id, status: 'ACTIVE', createdAt: t3 });
      await seedSubscription({
        id: 'sub-c',
        customerId: customer.id,
        status: 'CANCELLED',
        createdAt: new Date('2026-10-05T00:00:00Z'),
      });
      await seedInvoice({
        customerId: customer.id,
        subscriptionId: subA.id,
        amountCents: 4242,
        dueDate: new Date('2026-11-30T00:00:00Z'),
        createdAt: new Date('2026-10-05T00:00:00Z'),
      });

      const page = await svc.listSubscriptions({ status: 'ACTIVE', limit: 1, cursor: 'sub-a' });
      expect((page.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['sub-b']);
      expect(page.meta).toEqual({ nextCursor: 'sub-b', limit: 1 });

      const fromStart = await svc.listSubscriptions({ status: 'ACTIVE' });
      const rows = fromStart.data as Array<Record<string, unknown>>;
      expect(rows.map((r) => r.id)).toEqual(['sub-a', 'sub-b', 'sub-d']);
      expect(rows[0]).toMatchObject({
        lastInvoiceAmountCents: 4242,
        lastInvoiceDueDate: new Date('2026-11-30T00:00:00Z'),
      });
      expect(rows[1]).toMatchObject({ lastInvoiceAmountCents: null, lastInvoiceDueDate: null });
    });
  });

  describe('listInvoicePayments', () => {
    it('fatura inexistente → 404 sem PII', async () => {
      const err = await svc.listInvoicePayments('inv-ausente').catch((e) => e);
      expect(err).toBeInstanceOf(NotFoundException);
      expect(String((err as Error).message)).not.toMatch(/cpf|cnpj|email/i);
    });

    it('fatura sem payments → [] honesto', async () => {
      const inv = await seedInvoice();
      await expect(svc.listInvoicePayments(inv.id)).resolves.toEqual([]);
    });

    it('retorna payments da fatura ordenados por (createdAt,id)', async () => {
      const inv = await seedInvoice();
      await db.prisma.billingPayment.createMany({
        data: [
          {
            id: 'pay-2',
            provider: 'ASAAS',
            externalId: 'ext-2',
            customerId: 'cust-1',
            invoiceId: inv.id,
            amountCents: 200,
            idempotencyKey: 'k-2',
            status: 'PENDING',
            createdAt: new Date('2026-10-02T00:00:00Z'),
          },
          {
            id: 'pay-1',
            provider: 'ASAAS',
            externalId: 'ext-1',
            customerId: 'cust-1',
            invoiceId: inv.id,
            amountCents: 100,
            idempotencyKey: 'k-1',
            status: 'CONFIRMED',
            createdAt: new Date('2026-10-01T00:00:00Z'),
          },
        ],
      });
      const out = await svc.listInvoicePayments(inv.id);
      expect(out.map((p) => p.id)).toEqual(['pay-1', 'pay-2']);
    });
  });
});
