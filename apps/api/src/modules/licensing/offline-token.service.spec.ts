import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { validateOfflineToken } from './offline-jwt';
import { OfflineTokenError, OfflineTokenService } from './offline-token.service';

// Integração real com SQLite/Prisma: emissão do offline JWT contra a licença e
// o device persistidos (sem mock de SQL).
jest.setTimeout(30_000);

const ENV_KEYS = ['OFFLINE_TOKEN_SECRET', 'JWT_SECRET', 'JWT_ISS'] as const;
const SECRET = 'test-only-offline-secret-min-16-chars';
const DEV = 'a'.repeat(64);
const NOW = new Date('2026-10-10T12:00:00.000Z');

describe('OfflineTokenService (SQLite real)', () => {
  let db: TestDb;
  let svc: OfflineTokenService;
  let savedEnv: Record<string, string | undefined>;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new OfflineTokenService(db.prisma);
    // @prisma/client carrega o .env de dev: fixa explicitamente o segredo.
    savedEnv = {};
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    process.env.OFFLINE_TOKEN_SECRET = SECRET;
    process.env.JWT_ISS = 'aurum-bit';
  });

  afterAll(async () => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.licensingOutboxEvent.deleteMany();
    await db.prisma.licensingLicenseDevice.deleteMany();
    await db.prisma.licensingLicense.deleteMany();
  });

  const createLicense = (over: Partial<Prisma.LicensingLicenseUncheckedCreateInput> = {}) =>
    db.prisma.licensingLicense.create({
      data: {
        id: 'lic-1',
        ownerType: 'CUSTOMER',
        ownerId: 'cust-1',
        productId: 'prod-1',
        kind: 'monthly',
        status: 'active',
        key_hash: (randomUUID() + randomUUID()).replace(/-/g, ''),
        key_prefix: 'ABCD',
        key_last4: 'WXYZ',
        tokenVersion: 1,
        startsAt: new Date('2026-09-10T00:00:00Z'),
        expiresAt: new Date('2026-11-10T00:00:00Z'),
        graceUntil: new Date('2026-11-13T00:00:00Z'),
        features: [{ code: 'F1', channel: 'DESKTOP' }],
        ...over,
      },
    });

  const createDevice = (over: Partial<Prisma.LicensingLicenseDeviceUncheckedCreateInput> = {}) =>
    db.prisma.licensingLicenseDevice.create({
      data: {
        id: randomUUID(),
        licenseId: 'lic-1',
        device_hash: DEV,
        firstSeenAt: new Date('2026-10-01T00:00:00Z'),
        lastSeenAt: new Date('2026-10-09T12:00:00Z'),
        status: 'active',
        cloned_suspect: false,
        last_ctr: 3,
        ...over,
      },
    });

  const codeOf = async (p: Promise<unknown>): Promise<string> => {
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(OfflineTokenError);
    return (err as OfflineTokenError).code;
  };

  it('licença inexistente → 404 LICENSE_NOT_FOUND', async () => {
    expect(await codeOf(svc.mint('lic-x', DEV, NOW))).toBe('LICENSE_NOT_FOUND');
  });

  it('revoked/suspended/inactive → códigos próprios (403)', async () => {
    await createLicense({ status: 'revoked' });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('LICENSE_REVOKED');
    await db.prisma.licensingLicense.update({ where: { id: 'lic-1' }, data: { status: 'suspended' } });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('LICENSE_SUSPENDED');
    await db.prisma.licensingLicense.update({ where: { id: 'lic-1' }, data: { status: 'pending_payment' } });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('LICENSE_INACTIVE');
  });

  it('expirada além da graça → EXPIRED', async () => {
    await createLicense({
      expiresAt: new Date('2026-10-01T00:00:00Z'),
      graceUntil: new Date('2026-10-04T00:00:00Z'),
    });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('EXPIRED');
  });

  it('device inexistente → UNKNOWN_DEVICE; bloqueado → DEVICE_BLOCKED; clone → CLONE_SUSPECT; rotated → DEVICE_NOT_ACTIVE', async () => {
    await createLicense();
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('UNKNOWN_DEVICE');

    await createDevice({ status: 'blocked' });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('DEVICE_BLOCKED');

    await db.prisma.licensingLicenseDevice.updateMany({ data: { status: 'active', cloned_suspect: true } });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('CLONE_SUSPECT');

    await db.prisma.licensingLicenseDevice.updateMany({ data: { cloned_suspect: false, status: 'rotated' } });
    expect(await codeOf(svc.mint('lic-1', DEV, NOW))).toBe('DEVICE_NOT_ACTIVE');
  });

  it('emite token, incrementa o ctr e grava OfflineTokenIssued.v1 no outbox', async () => {
    await createLicense();
    await createDevice({ last_ctr: 3 });

    const out = await svc.mint('lic-1', DEV, NOW);

    expect(out.token_version).toBe(1);
    // off_exp = min(iat+7d, expires+7d) = 2026-10-17 (expira em 11-10).
    expect(new Date(out.off_exp * 1000).toISOString()).toBe('2026-10-17T12:00:00.000Z');
    expect(out.lic_exp).toBe(Math.floor(new Date('2026-11-10T00:00:00Z').getTime() / 1000));

    const dev = await db.prisma.licensingLicenseDevice.findFirstOrThrow();
    expect(dev.last_ctr).toBe(4);
    expect(dev.lastSeenAt).toEqual(NOW);

    const ev = await db.prisma.licensingOutboxEvent.findFirstOrThrow();
    expect(ev.type).toBe('OfflineTokenIssued.v1');
    expect(ev.payload).toMatchObject({ licenseId: 'lic-1', device_hash: DEV, ctr: 4, off_exp: out.off_exp });

    // O token emitido é verificável pela lib de validação (mesma assinatura).
    const verdict = validateOfflineToken(out.token, { secret: SECRET, expectedIss: 'aurum-bit', now: NOW });
    expect(verdict).toMatchObject({ verdict: 'ALLOW' });
  });
});
