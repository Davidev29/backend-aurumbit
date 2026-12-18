import { createTestDb, type TestDb } from '../src/common/testing/sqlite-test-db';

// Trilha de auditoria append-only no SQLite: triggers BEFORE UPDATE/DELETE
// abortam qualquer mutação (migration 20261218090000_audit_append_only).
jest.setTimeout(30_000);

describe('trilha de auditoria append-only (triggers SQLite)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  it('UPDATE na trilha → abortado e linha intacta', async () => {
    const row = await db.prisma.auditSecurityEvent.create({
      data: { type: 'LOGIN_FAILED', metadata: { reason: 'x' } },
    });
    await expect(db.prisma.auditSecurityEvent.updateMany({ data: { metadata: {} } })).rejects.toBeTruthy();
    const after = await db.prisma.auditSecurityEvent.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.metadata).toEqual({ reason: 'x' });
  });

  it('DELETE na trilha → abortado e linha intacta', async () => {
    await db.prisma.auditSecurityEvent.create({ data: { type: 'MFA_FAILED' } });
    const before = await db.prisma.auditSecurityEvent.count();
    await expect(db.prisma.auditSecurityEvent.deleteMany()).rejects.toBeTruthy();
    expect(await db.prisma.auditSecurityEvent.count()).toBe(before);
  });

  it('INSERT continua permitido', async () => {
    await expect(
      db.prisma.auditSecurityEvent.create({ data: { type: 'TOKEN_ROTATED' } }),
    ).resolves.toMatchObject({ type: 'TOKEN_ROTATED' });
  });
});
