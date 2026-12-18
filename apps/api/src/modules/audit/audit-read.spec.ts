import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { AuditReadService } from './audit-read.service';

// Integração real com SQLite (Prisma): sem mock de SQL.
jest.setTimeout(30_000);

describe('AuditReadService.listEvents (SQLite real)', () => {
  let db: TestDb;
  let svc: AuditReadService;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new AuditReadService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.auditAuditEvent.deleteMany();
  });

  const event = (id: string, over: Record<string, unknown> = {}) =>
    db.prisma.auditAuditEvent.create({
      data: {
        id,
        actorId: 'u-1',
        action: 'license.reveal',
        entity: 'license',
        entityId: 'lic-1',
        metadata: {},
        ...over,
      },
    });

  it('tabela vazia → { data: [], meta } honesto', async () => {
    await expect(svc.listEvents({})).resolves.toEqual({ data: [], meta: { nextCursor: null, limit: 20 } });
  });

  it('mapeia filtros p/ colunas reais (actor/resource/correlationId/from/to)', async () => {
    await event('evt-1', { metadata: { correlationId: 'corr-1' }, createdAt: new Date('2026-10-02T00:00:00Z') });
    await event('evt-2', {
      actorId: 'u-2',
      entity: 'invoice',
      metadata: { correlationId: 'corr-2' },
      createdAt: new Date('2026-11-15T00:00:00Z'),
    });

    const out = await svc.listEvents({
      actor: 'u-1',
      resource: 'license',
      correlationId: 'corr-1',
      from: '2026-10-01',
      to: '2026-10-31',
      limit: 10,
    });
    expect(out.data).toHaveLength(1);
    expect((out.data[0] as { id: string }).id).toBe('evt-1');
  });

  it('cursor = id opaco com keyset (createdAt, id); nunca offset; teto 100', async () => {
    const at = new Date('2026-10-02T00:00:00Z');
    await event('evt-a', { createdAt: at });
    await event('evt-b', { createdAt: at });
    await event('evt-c', { createdAt: new Date('2026-10-03T00:00:00Z') });

    const out = await svc.listEvents({ limit: 5000, cursor: 'evt-a' });
    expect(out.meta.limit).toBe(100);
    expect((out.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['evt-b', 'evt-c']);
    expect(out.meta.nextCursor).toBeNull();
  });

  it('sonda limit+1: mais linhas que o limite corta e ancora o nextCursor', async () => {
    const at = new Date('2026-10-02T00:00:00Z');
    await event('evt-a', { createdAt: at });
    await event('evt-b', { createdAt: at });
    await event('evt-c', { createdAt: new Date('2026-10-03T00:00:00Z') });

    const out = await svc.listEvents({ limit: 1, cursor: 'evt-a' });
    expect(out.data).toHaveLength(1);
    expect(out.meta).toEqual({ nextCursor: 'evt-b', limit: 1 });
  });

  it('cursor desconhecido recomeça do início', async () => {
    await event('evt-1');
    const out = await svc.listEvents({ cursor: 'evt-fantasma' });
    expect(out.data).toHaveLength(1);
    expect(out.meta.nextCursor).toBeNull();
  });
});
