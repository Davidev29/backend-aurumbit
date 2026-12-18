import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { __setSecurityEventSinkForTests } from '../audit/security-events';
import { hashIp } from './device-hash';
import {
  DeviceConflictError,
  DeviceLimitError,
  DevicesService,
  LicenseNotFoundError,
  ROTATE_DUAL_ACCEPT_MS,
} from './devices.service';

// Integração real com SQLite/Prisma (sem mock de SQL). Regras preservadas do
// spec antigo: limite de devices, rotação/duplo-aceite, clone e outbox.
jest.setTimeout(30_000);

const H = (c: string) => c.repeat(64);
const OLD = H('a');
const NEW1 = H('b');
const NEW2 = H('c');
const NOW = new Date('2026-10-10T12:00:00.000Z');
const IP_A = '192.168.0.10';
const IP_B = '192.168.0.20';
const SALT = 'test-salt-1234';

const ENV_KEYS = ['IP_HASH_SALT', 'LICENSING_DEVICE_SECRET'] as const;

describe('DevicesService (SQLite real)', () => {
  let db: TestDb;
  let svc: DevicesService;
  let savedEnv: Record<string, string | undefined>;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new DevicesService(db.prisma);
    // Trilha de segurança é best-effort e fora do escopo: pool no-op.
    __setSecurityEventSinkForTests({ write: async () => undefined });
    // @prisma/client carrega o .env de dev: fixa explicitamente os segredos.
    savedEnv = {};
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    process.env.IP_HASH_SALT = SALT;
    process.env.LICENSING_DEVICE_SECRET = 'test-device-secret';
  });

  afterAll(async () => {
    __setSecurityEventSinkForTests(undefined);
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

  const createLicense = (over: Partial<Prisma.LicensingLicenseUncheckedCreateInput> = {}) => {
    const at = new Date('2026-09-10T00:00:00Z');
    return db.prisma.licensingLicense.create({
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
        maxDevices: 1,
        startsAt: at,
        expiresAt: new Date('2026-11-10T00:00:00Z'),
        graceUntil: new Date('2026-11-13T00:00:00Z'),
        ...over,
      },
    });
  };

  const createDevice = (over: Partial<Prisma.LicensingLicenseDeviceUncheckedCreateInput> = {}) => {
    const at = new Date('2026-10-01T00:00:00Z');
    return db.prisma.licensingLicenseDevice.create({
      data: {
        id: randomUUID(),
        licenseId: 'lic-1',
        device_hash: OLD,
        firstSeenAt: at,
        lastSeenAt: new Date('2026-10-09T12:00:00Z'),
        ip_hint: '10.0.0.0/24',
        ip_hash: 'h',
        status: 'active',
        cloned_suspect: false,
        last_ctr: 3,
        last_country: 'BR',
        ...over,
      },
    });
  };

  const outbox = (type: string) =>
    db.prisma.licensingOutboxEvent.findMany({ where: { type } });

  describe('limite de devices', () => {
    it('nega quando o limite foi atingido e retorna a lista', async () => {
      await createLicense({ maxDevices: 1 });
      await createDevice({ device_hash: OLD });
      const err = await svc.linkDevice('lic-1', { device_hash: NEW1 }, NOW).catch((e) => e);
      expect(err).toBeInstanceOf(DeviceLimitError);
      expect((err as DeviceLimitError).code).toBe('DEVICE_LIMIT');
      expect((err as DeviceLimitError).devices).toHaveLength(1);
      expect((err as DeviceLimitError).devices[0].device_hash).toBe(OLD);
    });

    it('vincula quando há vaga e emite DeviceLinked', async () => {
      await createLicense({ maxDevices: 3 });
      const out = await svc.linkDevice('lic-1', { device_hash: NEW2 }, NOW);
      expect(out.created).toBe(true);
      expect(out.device.device_hash).toBe(NEW2);
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(1);
      const [ev] = await outbox('DeviceLinked.v1');
      expect(ev.payload).toMatchObject({ licenseId: 'lic-1', device_hash: NEW2 });
    });

    it('re-link do mesmo hash é idempotente (sem novo device nem outbox)', async () => {
      await createLicense();
      await createDevice({ device_hash: OLD });
      const out = await svc.linkDevice('lic-1', { device_hash: OLD }, NOW);
      expect(out.created).toBe(false);
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(1);
      expect(await outbox('DeviceLinked.v1')).toHaveLength(0);
    });

    it('licença inexistente → LicenseNotFoundError; inativa → LICENSE_INACTIVE', async () => {
      await expect(svc.linkDevice('lic-x', { device_hash: NEW1 }, NOW)).rejects.toBeInstanceOf(
        LicenseNotFoundError,
      );
      await createLicense({ status: 'suspended' });
      await expect(svc.linkDevice('lic-1', { device_hash: NEW1 }, NOW)).rejects.toMatchObject({
        code: 'LICENSE_INACTIVE',
      });
    });

    it('listDevices de licença inexistente → LicenseNotFoundError', async () => {
      await expect(svc.listDevices('lic-x')).rejects.toBeInstanceOf(LicenseNotFoundError);
    });
  });

  describe('promo: limite conta máquinas distintas (IP)', () => {
    it('mesmo IP + instância nova reafirma o device sem consumir slot', async () => {
      await createLicense({ ownerType: 'PROMO', maxDevices: 3 });
      await createDevice({ device_hash: OLD, ip_hash: hashIp(IP_A, SALT) });

      const out = await svc.linkDevice('lic-1', { app_instance_id: 'inst-nova', ip: IP_A }, NOW);
      expect(out.created).toBe(false);
      expect(out.device.device_hash).toBe(OLD);
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(1);
      expect(await outbox('DeviceLinked.v1')).toHaveLength(0);
    });

    it('IP distinto consome slot (nova máquina)', async () => {
      await createLicense({ ownerType: 'PROMO', maxDevices: 3 });
      await createDevice({ device_hash: OLD, ip_hash: hashIp(IP_A, SALT) });

      const out = await svc.linkDevice('lic-1', { app_instance_id: 'inst-outro-pc', ip: IP_B }, NOW);
      expect(out.created).toBe(true);
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(2);
    });

    it('ponte legada: linha com hash do IP cru (::ffff:) ainda é reconhecida', async () => {
      await createLicense({ ownerType: 'PROMO', maxDevices: 3 });
      await createDevice({ device_hash: OLD, ip_hash: hashIp(`::ffff:${IP_A}`, SALT) });

      const out = await svc.linkDevice('lic-1', { app_instance_id: 'inst-nova', ip: `::ffff:${IP_A}` }, NOW);
      expect(out.created).toBe(false);
      expect(out.device.device_hash).toBe(OLD);
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(1);
    });

    it('licença paga (CUSTOMER) mantém o estrito por instalação mesmo no mesmo IP', async () => {
      await createLicense({ maxDevices: 3 });
      await createDevice({ device_hash: OLD, ip_hash: hashIp(IP_A, SALT) });

      const out = await svc.linkDevice('lic-1', { app_instance_id: 'inst-nova', ip: IP_A }, NOW);
      expect(out.created).toBe(true);
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(2);
    });
  });

  describe('rotate (janela 15min, duplo-aceite)', () => {
    it('rotaciona e abre janela de 15min com DeviceRotated', async () => {
      await createLicense();
      await createDevice();
      const out = await svc.rotateDevice('lic-1', { oldHash: OLD, newHash: NEW1 }, NOW);

      expect(out.oldDevice.status).toBe('rotated');
      expect(out.newDevice.device_hash).toBe(NEW1);
      expect(out.dualAcceptUntil.getTime() - NOW.getTime()).toBe(ROTATE_DUAL_ACCEPT_MS);

      const oldRow = await db.prisma.licensingLicenseDevice.findFirstOrThrow({
        where: { device_hash: OLD },
      });
      expect(oldRow.status).toBe('rotated');
      expect(oldRow.rotated_to).toBe(NEW1);
      expect(oldRow.rotate_expires_at).toEqual(new Date(NOW.getTime() + ROTATE_DUAL_ACCEPT_MS));
      const [ev] = await outbox('DeviceRotated.v1');
      expect(ev.payload).toMatchObject({ old_device_hash: OLD, new_device_hash: NEW1 });
    });

    it('hash antigo dentro da janela → DUAL_ACCEPT_ROTATE; após → ROTATED_EXPIRED', async () => {
      await createLicense();
      await createDevice({
        status: 'rotated',
        rotated_to: NEW1,
        rotate_expires_at: new Date('2026-10-10T12:15:00Z'),
      });

      const within = await svc.validateOnline(
        'lic-1',
        { deviceHash: OLD, country: 'BR', ctr: 4 },
        new Date('2026-10-10T12:10:00Z'),
      );
      expect(within).toMatchObject({ allow: true, reason: 'DUAL_ACCEPT_ROTATE' });

      const after = await svc.validateOnline(
        'lic-1',
        { deviceHash: OLD, country: 'BR', ctr: 4 },
        new Date('2026-10-10T12:16:00Z'),
      );
      expect(after).toEqual({ allow: false, degraded: false, reason: 'ROTATED_EXPIRED' });
    });

    it('novo hash já vinculado → DEVICE_CONFLICT', async () => {
      await createLicense();
      await createDevice({ device_hash: OLD });
      await createDevice({ device_hash: NEW1 });
      const err = await svc
        .rotateDevice('lic-1', { oldHash: OLD, newHash: NEW1 }, NOW)
        .catch((e) => e);
      expect(err).toBeInstanceOf(DeviceConflictError);
      expect((err as DeviceConflictError).code).toBe('DEVICE_CONFLICT');
    });
  });

  describe('clone (marca + outbox + DENY CLONE_SUSPECT)', () => {
    it('geo impossível (BR→JP em minutos) → CLONE_SUSPECT + DeviceCloneSuspected', async () => {
      await createLicense();
      await createDevice({ lastSeenAt: new Date('2026-10-10T11:30:00.000Z') });

      const decision = await svc.validateOnline(
        'lic-1',
        { deviceHash: OLD, country: 'JP', ctr: 4 },
        NOW,
      );
      expect(decision).toEqual({ allow: false, degraded: false, reason: 'CLONE_SUSPECT' });

      const row = await db.prisma.licensingLicenseDevice.findFirstOrThrow();
      expect(row.cloned_suspect).toBe(true);
      expect((row.cloned_evidence as Record<string, unknown>).reasons).toEqual(
        expect.arrayContaining(['impossible-travel']),
      );
      expect(await outbox('DeviceCloneSuspected.v1')).toHaveLength(1);
    });

    it('iat futuro → CLONE_SUSPECT', async () => {
      await createLicense();
      await createDevice();
      const decision = await svc.validateOnline(
        'lic-1',
        { deviceHash: OLD, country: 'BR', tokenIatS: Math.floor(NOW.getTime() / 1000) + 3600, ctr: 4 },
        NOW,
      );
      expect(decision).toEqual({ allow: false, degraded: false, reason: 'CLONE_SUSPECT' });
    });

    it('contador divergente → CLONE_SUSPECT', async () => {
      await createLicense();
      await createDevice({ last_ctr: 10 });
      const decision = await svc.validateOnline('lic-1', { deviceHash: OLD, country: 'BR', ctr: 2 }, NOW);
      expect(decision).toEqual({ allow: false, degraded: false, reason: 'CLONE_SUSPECT' });
    });

    it('device já marcado → DENY direto sem reemitir outbox', async () => {
      await createLicense();
      await createDevice({ cloned_suspect: true });
      const decision = await svc.validateOnline('lic-1', { deviceHash: OLD, country: 'BR', ctr: 4 }, NOW);
      expect(decision).toEqual({ allow: false, degraded: false, reason: 'CLONE_SUSPECT' });
      expect(await outbox('DeviceCloneSuspected.v1')).toHaveLength(0);
    });

    it('device bloqueado → DEVICE_BLOCKED', async () => {
      await createLicense();
      await createDevice({ status: 'blocked' });
      const decision = await svc.validateOnline('lic-1', { deviceHash: OLD, country: 'BR' }, NOW);
      expect(decision).toEqual({ allow: false, degraded: false, reason: 'DEVICE_BLOCKED' });
    });

    it('licença expirada além da graça → EXPIRED', async () => {
      await createLicense({
        expiresAt: new Date('2026-10-01T00:00:00Z'),
        graceUntil: new Date('2026-10-04T00:00:00Z'),
      });
      await createDevice();
      const decision = await svc.validateOnline('lic-1', { deviceHash: OLD, country: 'BR' }, NOW);
      expect(decision).toEqual({ allow: false, degraded: false, reason: 'EXPIRED' });
    });

    it('sighting normal atualiza lastSeenAt/ctr monotônico e não emite clone', async () => {
      await createLicense();
      await createDevice({ last_ctr: 3 });
      const decision = await svc.validateOnline('lic-1', { deviceHash: OLD, country: 'BR', ctr: 4 }, NOW);
      expect(decision).toMatchObject({ allow: true, reason: 'ACTIVE' });
      const row = await db.prisma.licensingLicenseDevice.findFirstOrThrow();
      expect(row.last_ctr).toBe(4);
      expect(row.lastSeenAt).toEqual(NOW);
      expect(await outbox('DeviceCloneSuspected.v1')).toHaveLength(0);
    });
  });

  describe('block/unlink', () => {
    it('block grava status + DeviceBlocked; device desconhecido → UNKNOWN_DEVICE', async () => {
      await createLicense();
      await createDevice();
      const view = await svc.blockDevice('lic-1', OLD, 'fraude', NOW);
      expect(view.status).toBe('blocked');
      const row = await db.prisma.licensingLicenseDevice.findFirstOrThrow();
      expect(row.status).toBe('blocked');
      const [ev] = await outbox('DeviceBlocked.v1');
      expect(ev.payload).toMatchObject({ device_hash: OLD, reason: 'fraude' });

      await expect(svc.blockDevice('lic-1', NEW1, 'x', NOW)).rejects.toMatchObject({
        code: 'UNKNOWN_DEVICE',
      });
    });

    it('unlink remove o vínculo e mantém o hash na trilha; 2ª vez removed=false', async () => {
      await createLicense();
      await createDevice();
      await expect(svc.unlinkDevice('lic-1', OLD, NOW)).resolves.toEqual({ removed: true });
      expect(await db.prisma.licensingLicenseDevice.count()).toBe(0);
      await expect(svc.unlinkDevice('lic-1', OLD, NOW)).resolves.toEqual({ removed: false });

      const evs = await outbox('DeviceUnlinked.v1');
      expect(evs.map((e) => (e.payload as Record<string, unknown>).removed)).toEqual([true, false]);
      await expect(svc.unlinkDevice('lic-x', OLD, NOW)).rejects.toBeInstanceOf(LicenseNotFoundError);
    });
  });
});
