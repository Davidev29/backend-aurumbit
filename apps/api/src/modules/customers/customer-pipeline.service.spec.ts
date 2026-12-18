import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { CustomerPipelineService } from './customer-pipeline.service';

// Integração real com SQLite: migration baseline num arquivo temporário e
// serviço exercitado via Prisma Client (sem mocks de SQL).
jest.setTimeout(30_000);

describe('CustomerPipelineService (SQLite real)', () => {
  let db: TestDb;
  let svc: CustomerPipelineService;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new CustomerPipelineService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.customersCustomerProfile.deleteMany();
    await db.prisma.authUserIdentity.deleteMany();
  });

  const identity = (id: string, over: Record<string, unknown> = {}) =>
    db.prisma.authUserIdentity.create({
      data: {
        id,
        email_norm: `${id}@aurum.test`,
        email_display: `${id}@aurum.test`,
        ...over,
      },
    });

  const profile = (identityId: string, over: Record<string, unknown> = {}) =>
    db.prisma.customersCustomerProfile.create({
      data: { kind: 'PF', identityId, email: `${identityId}@aurum.test`, ...over },
    });

  it('sync cria PROSPECT p/ identidade não verificada e ACTIVE p/ verificada', async () => {
    await identity('u1', { status: 'PENDING_VERIFICATION' });
    await identity('u2', { status: 'ACTIVE', email_verified_at: new Date('2026-10-17T10:00:00Z') });

    const processed = await svc.syncIdentities();
    expect(processed).toBe(2);

    const rows = await db.prisma.customersCustomerProfile.findMany({ orderBy: { identityId: 'asc' } });
    expect(rows.map((r) => r.status)).toEqual(['PROSPECT', 'ACTIVE']);
  });

  it('sync é monotônico: promove PROSPECT→ACTIVE, nunca rebaixa estágio comercial', async () => {
    await identity('u3', { status: 'ACTIVE', email_verified_at: new Date() });
    await profile('u3', { status: 'PROSPECT' });

    await identity('u4', { status: 'ACTIVE', email_verified_at: new Date() });
    await profile('u4', { status: 'SUSPENDED' });

    await svc.syncIdentities();

    const p3 = await db.prisma.customersCustomerProfile.findUnique({ where: { identityId: 'u3' } });
    const p4 = await db.prisma.customersCustomerProfile.findUnique({ where: { identityId: 'u4' } });
    expect(p3?.status).toBe('ACTIVE');
    expect(p4?.status).toBe('SUSPENDED');
  });

  it('list mapeia linha: nome vazio cai para a parte local do e-mail', async () => {
    await identity('u5', { status: 'ACTIVE', email_verified_at: new Date(), email_display: 'cliente@aurum.test' });
    await profile('u5', { name: '', email: 'cliente@aurum.test' });

    const page = await svc.list();
    expect(page.data[0]?.name).toBe('cliente');
    expect(page.data[0]?.emailVerified).toBe(true);
    expect(page.data[0]?.stage).toBe('ACTIVE');
  });

  it('list preserva nome preenchido e estágio', async () => {
    await identity('u6', { status: 'ACTIVE', email_verified_at: new Date() });
    await profile('u6', { name: 'Maria Souza', status: 'ACTIVE' });

    const page = await svc.list();
    expect(page.data[0]?.name).toBe('Maria Souza');
    expect(page.data[0]?.stage).toBe('ACTIVE');
  });

  it('cursor: nextCursor só quando há página seguinte; última página = null', async () => {
    for (const [i, id] of ['a', 'b', 'c'].entries()) {
      await identity(id, { status: 'PENDING_VERIFICATION' });
      await profile(id, { id, createdAt: new Date(Date.UTC(2026, 9, 17, 10, i)) });
    }

    const first = await svc.list({ limit: 2 });
    expect(first.data).toHaveLength(2);
    expect(first.meta.nextCursor).toBe('b');

    const second = await svc.list({ limit: 2, cursor: first.meta.nextCursor });
    expect(second.data).toHaveLength(1);
    expect(second.meta.nextCursor).toBeNull();
  });

  it('filtros q e stage são aplicados', async () => {
    await identity('u7', { status: 'ACTIVE', email_verified_at: new Date() });
    await profile('u7', { name: 'Maria Souza', status: 'ACTIVE' });
    await identity('u8', { status: 'PENDING_VERIFICATION' });
    await profile('u8', { name: 'João Lima', status: 'PROSPECT' });

    expect((await svc.list({ q: 'maria' })).data).toHaveLength(1);
    expect((await svc.list({ stage: 'PROSPECT' })).data).toHaveLength(1);
    expect((await svc.list({ q: '  ' })).data.length).toBeGreaterThanOrEqual(2);
  });

  it('limit é limitado a 100', async () => {
    await identity('u9', { status: 'PENDING_VERIFICATION' });
    await profile('u9');
    const page = await svc.list({ limit: 999_999 });
    expect(page.meta.limit).toBe(100);
  });

  it('countByStage: zeros para estágios ausentes', async () => {
    await identity('u10', { status: 'PENDING_VERIFICATION' });
    await profile('u10', { status: 'PROSPECT' });
    await identity('u11', { status: 'ACTIVE', email_verified_at: new Date() });
    await profile('u11', { status: 'ACTIVE' });

    const counts = await svc.countByStage();
    expect(counts).toEqual({ PROSPECT: 1, PENDING_PAYMENT: 0, ACTIVE: 1, SUSPENDED: 0, CANCELLED: 0 });
  });
});
