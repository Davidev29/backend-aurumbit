import type { Prisma } from '@prisma/client';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import {
  SECURITY_EVENT_TYPES,
  __setSecurityEventSinkForTests,
  emitSecurityEvent,
  sanitizeSecurityMetadata,
  type SecurityEventSink,
} from './security-events';

jest.setTimeout(30_000);

// Trilha de segurança: só INSERT, metadata sem PII, vocabulário fechado em 6
// tipos e nunca quebra o chamador.

function fakeSink() {
  const writes: Array<Parameters<SecurityEventSink['write']>[0]> = [];
  const sink: SecurityEventSink = {
    write: async (input) => {
      writes.push(input);
    },
  };
  return { sink, writes };
}

describe('security-events', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(() => {
    __setSecurityEventSinkForTests(undefined);
  });

  it('expõe exatamente os 6 tipos do CHECK do DDL', () => {
    expect([...SECURITY_EVENT_TYPES].sort()).toEqual(
      ['CLONE_SUSPECT', 'DEVICE_BLOCKED', 'KEY_REVEALED', 'LOGIN_FAILED', 'MFA_FAILED', 'TOKEN_ROTATED'].sort(),
    );
  });

  it('tipo fora do vocabulário → throw (fail-fast de programador)', async () => {
    const { sink, writes } = fakeSink();
    await expect(emitSecurityEvent(sink, { type: 'HACKED' as never })).rejects.toThrow(/inválido/);
    expect(writes).toHaveLength(0);
  });

  it('descarta e-mail/ip/token/chave/appInstanceId', () => {
    expect(
      sanitizeSecurityMetadata({
        reason: 'INVALID_CREDENTIALS',
        reasons: ['ctr-rollback'],
        keyMasked: 'AURUM-••••-AB12',
        device_hash: 'abc123',
        familyId: 'fam-1',
        correlationId: 'corr-1',
        email: 'user@example.com',
        ip: '10.0.0.1',
        token: 'raw-token',
        password: 'segredo',
        licenseKey: 'AURUM-AAAA-BBBB-CC12',
        key_hash: 'deadbeef',
        appInstanceId: 'inst-1',
        city: 'São Paulo',
      }),
    ).toEqual({
      reason: 'INVALID_CREDENTIALS',
      reasons: ['ctr-rollback'],
      keyMasked: 'AURUM-••••-AB12',
      device_hash: 'abc123',
      familyId: 'fam-1',
      correlationId: 'corr-1',
    });
  });

  it('KEY_REVEALED preserva keyMasked e descarta chave plaintext (PII/segredo)', async () => {
    const { sink, writes } = fakeSink();
    await emitSecurityEvent(sink, {
      type: 'KEY_REVEALED',
      actorId: 'u-1',
      entity: 'license',
      entityId: 'lic-1',
      metadata: { keyMasked: 'AURUM-••••-AB12', licenseKey: 'PLAIN' },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      type: 'KEY_REVEALED',
      actorId: 'u-1',
      entity: 'license',
      entityId: 'lic-1',
      metadata: { keyMasked: 'AURUM-••••-AB12' },
    });
  });

  it('persiste na trilha via Prisma (só INSERT)', async () => {
    const sink: SecurityEventSink = {
      write: async (i) => {
        await db.prisma.auditSecurityEvent.create({
          data: {
            type: i.type,
            actorId: i.actorId ?? null,
            entity: i.entity ?? null,
            entityId: i.entityId ?? null,
            metadata: i.metadata as Prisma.InputJsonValue,
          },
        });
      },
    };
    await emitSecurityEvent(sink, {
      type: 'LOGIN_FAILED',
      actorId: 'u-1',
      entity: 'user_identity',
      entityId: 'u-1',
      metadata: { reason: 'INVALID_CREDENTIALS', email: 'x@y' },
    });
    const row = await db.prisma.auditSecurityEvent.findFirstOrThrow();
    expect(row).toMatchObject({
      type: 'LOGIN_FAILED',
      actorId: 'u-1',
      entity: 'user_identity',
      entityId: 'u-1',
      metadata: { reason: 'INVALID_CREDENTIALS' },
    });
  });

  it('sink ausente → no-op (resolve, sem throw)', async () => {
    __setSecurityEventSinkForTests(undefined);
    await expect(
      emitSecurityEvent(undefined, { type: 'MFA_FAILED', metadata: { reason: 'x' } }),
    ).resolves.toBeUndefined();
  });

  it('falha do INSERT → resolve (trilha nunca quebra login/refresh/reveal)', async () => {
    const sink: SecurityEventSink = {
      write: async () => {
        throw new Error('connection refused');
      },
    };
    await expect(
      emitSecurityEvent(sink, { type: 'TOKEN_ROTATED', metadata: { reason: 'ROTATED' } }),
    ).resolves.toBeUndefined();
  });
});
