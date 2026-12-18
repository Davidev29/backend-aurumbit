import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { RetentionMetrics } from './retention.metrics';
import {
  RETENTION_BATCH,
  countRetention,
  purgeRetention,
  retentionCutoff,
  runRetentionPolicy,
} from './retention.service';
import { allRetentionJobs, retentionJobId, retentionJobOptions, RETENTION_SCHEDULE } from './retention.queues';

jest.setTimeout(30_000);

const NOW = new Date('2026-12-18T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);

describe('retenção (SQLite real)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
    await db.prisma.authUserIdentity.create({
      data: { id: 'u1', email_norm: 'u1@aurum.test', email_display: 'u1@aurum.test' },
    });
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.authAuthSession.deleteMany();
    await db.prisma.communicationsEmailMessage.deleteMany();
    await db.prisma.licensingLicenseDevice.deleteMany();
    await db.prisma.licensingLicense.deleteMany();
    await db.prisma.authOutboxEvent.deleteMany();
  });

  /** Semeia 1 elegível e 1 recente em cada fonte. */
  async function seed(): Promise<void> {
    await db.prisma.authAuthSession.createMany({
      data: [
        { id: 'sess-old', identity_id: 'u1', family_id: 'f1', expires_at: daysAgo(40) },
        { id: 'sess-new', identity_id: 'u1', family_id: 'f2', expires_at: daysAgo(-10) },
      ],
    });
    await db.prisma.communicationsEmailMessage.createMany({
      data: [
        { id: 'em-old', eventId: 'evt-old', recipientHash: 'h', recipientMasked: 'a***@x', template: 'verify-email', variables: { token: 'x' }, createdAt: daysAgo(100) },
        { id: 'em-empty', eventId: 'evt-empty', recipientHash: 'h', recipientMasked: 'a***@x', template: 'verify-email', variables: {}, createdAt: daysAgo(100) },
        { id: 'em-new', eventId: 'evt-new', recipientHash: 'h', recipientMasked: 'a***@x', template: 'verify-email', variables: { token: 'y' }, createdAt: daysAgo(10) },
      ],
    });
    await db.prisma.licensingLicense.createMany({
      data: [
        { id: 'lic-old', ownerType: 'CUSTOMER', ownerId: 'c1', productId: 'p1', key_hash: 'k-old', key_prefix: 'A', key_last4: '0001', expiresAt: daysAgo(400) },
        { id: 'lic-new', ownerType: 'CUSTOMER', ownerId: 'c1', productId: 'p1', key_hash: 'k-new', key_prefix: 'A', key_last4: '0002', expiresAt: daysAgo(-30) },
      ],
    });
    await db.prisma.licensingLicenseDevice.createMany({
      data: [
        { id: 'dev-old', licenseId: 'lic-old', device_hash: 'dev-old', ip_hash: 'ip-old', createdAt: daysAgo(100) },
        { id: 'dev-new', licenseId: 'lic-new', device_hash: 'dev-new', ip_hash: 'ip-new', createdAt: daysAgo(100) },
      ],
    });
    await db.prisma.authOutboxEvent.createMany({
      data: [
        { id: 'ob-old', eventId: 'evt-ob-old', aggregate: 'auth', aggregateId: 'u1', type: 'x', payload: {}, published: true, occurredAt: daysAgo(31) },
        { id: 'ob-recent', eventId: 'evt-ob-recent', aggregate: 'auth', aggregateId: 'u1', type: 'x', payload: {}, published: true, occurredAt: daysAgo(1) },
        { id: 'ob-unpublished', eventId: 'evt-ob-unp', aggregate: 'auth', aggregateId: 'u1', type: 'x', payload: {}, published: false, occurredAt: daysAgo(31) },
      ],
    });
  }

  it('5 políticas cobertas com agendamento diário + jobId fixo (dedupe)', () => {
    expect(allRetentionJobs()).toHaveLength(5);
    for (const job of allRetentionJobs()) {
      expect(retentionJobId(job)).toContain('retention-daily:');
      const opts = retentionJobOptions(job);
      expect(opts.repeat).toEqual({ pattern: RETENTION_SCHEDULE.pattern, tz: 'America/Sao_Paulo' });
      expect(opts.jobId).toBe(retentionJobId(job));
    }
  });

  it('cutoff = now - janela', () => {
    expect(retentionCutoff(NOW, 30).toISOString()).toBe('2026-11-18T12:00:00.000Z');
    expect(retentionCutoff(NOW, 365).toISOString()).toBe('2025-12-18T12:00:00.000Z');
  });

  it('dry-run conta elegíveis por política SEM mutar', async () => {
    await seed();
    expect(await countRetention(db.prisma, 'retention.outbox-purge', NOW)).toBe(1);
    expect(await countRetention(db.prisma, 'retention.email-vars-anon', NOW)).toBe(1);
    expect(await countRetention(db.prisma, 'retention.session-purge', NOW)).toBe(1);
    expect(await countRetention(db.prisma, 'retention.ip-hash-purge', NOW)).toBe(2);
    expect(await countRetention(db.prisma, 'retention.device-hash-anon', NOW)).toBe(1);

    const metrics = new RetentionMetrics();
    const out = await runRetentionPolicy(db.prisma, metrics, 'retention.outbox-purge', { dryRun: true, now: NOW });
    expect(out).toMatchObject({ policy: 'retention.outbox-purge', dryRun: true, count: 1 });
    expect(metrics.get('retention.dry_run')).toBe(1);
    expect(metrics.get('retention.outbox.purged')).toBe(0);
    // nada foi mutado
    expect(await db.prisma.authOutboxEvent.count()).toBe(3);
  });

  it('purge real: outbox só publicado e antigo', async () => {
    await seed();
    const metrics = new RetentionMetrics();
    const out = await runRetentionPolicy(db.prisma, metrics, 'retention.outbox-purge', { dryRun: false, now: NOW });
    expect(out.count).toBe(1);
    expect(metrics.get('retention.outbox.purged')).toBe(1);
    const ids = (await db.prisma.authOutboxEvent.findMany({ select: { id: true } })).map((r) => r.id).sort();
    expect(ids).toEqual(['ob-recent', 'ob-unpublished']);
  });

  it('purge real: anonimiza vars de e-mail e ip_hash, apaga sessão e anonimiza device', async () => {
    await seed();
    expect(await purgeRetention(db.prisma, 'retention.email-vars-anon', NOW)).toBe(1);
    expect((await db.prisma.communicationsEmailMessage.findUnique({ where: { id: 'em-old' } }))?.variables).toEqual({});

    expect(await purgeRetention(db.prisma, 'retention.session-purge', NOW)).toBe(1);
    expect(await db.prisma.authAuthSession.count()).toBe(1);

    expect(await purgeRetention(db.prisma, 'retention.ip-hash-purge', NOW)).toBe(2);
    expect(await db.prisma.licensingLicenseDevice.count({ where: { ip_hash: { not: null } } })).toBe(0);

    expect(await purgeRetention(db.prisma, 'retention.device-hash-anon', NOW)).toBe(1);
    const oldDevice = await db.prisma.licensingLicenseDevice.findUnique({ where: { id: 'dev-old' } });
    expect(oldDevice?.device_hash.startsWith('anon:')).toBe(true);
    expect((await db.prisma.licensingLicenseDevice.findUnique({ where: { id: 'dev-new' } }))?.device_hash).toBe('dev-new');
  });

  it('batch limita o purge por tick (idempotente no próximo)', async () => {
    await db.prisma.authAuthSession.createMany({
      data: [1, 2, 3].map((i) => ({ id: `s${i}`, identity_id: 'u1', family_id: `f${i}`, expires_at: daysAgo(40) })),
    });
    expect(await purgeRetention(db.prisma, 'retention.session-purge', NOW, 2)).toBe(2);
    expect(await db.prisma.authAuthSession.count()).toBe(1);
    expect(await purgeRetention(db.prisma, 'retention.session-purge', NOW, RETENTION_BATCH)).toBe(1);
  });
});
