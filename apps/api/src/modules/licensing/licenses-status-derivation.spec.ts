import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { __setSecurityEventSinkForTests } from '../audit/security-events';
import {
  GRACE_MS,
  KEY_FORMAT,
  decryptLicenseKey,
  effectiveStatus,
  sha256Hex,
} from './license-keys';
import {
  LICENSE_HISTORY_TYPES,
  LICENSE_OUTBOX_TYPES,
  LicensesService,
  statusSqlPredicate,
} from './licenses.service';

// Integração real com SQLite/Prisma (sem mock de SQL): as linhas de licença e
// os eventos de outbox são gravados no banco temporário e lidos pelo serviço.
jest.setTimeout(30_000);

// ---------------------------------------------------------------------------
// Regressão do bug reportado: "modal de visualização de um produto criado:
// onde atualmente não está refletindo chaves vencidas ou defasadas".
//
// D1 — `licenseHistory` tirava o status do TIPO DO EVENTO, nunca do relógio:
//       uma licença com `expiresAt` no passado voltava 'active' (verde).
// D2 — o retorno não tinha `expiresAt`/`graceUntil`/`kind` (UI sem hora).
// D4 — o histórico só concatenava eventos; nunca lia a linha da licença.
// D5 — a leitura omitia `maxDevices` — a UI recebia `undefined`.
// ---------------------------------------------------------------------------

const REAL_LICENSE_ID = '0b5878f2-365c-49b6-9916-0409e9f20686';
// Row real do banco docker `aurumbit` (lido em 2026-10-17 19:09Z).
const REAL_EXPIRES_AT = new Date('2026-10-17T00:18:27.271Z');
const ISSUED_AT = new Date('2026-10-16T18:18:27.271Z');
const NOW_AFTER_EXPIRY = new Date('2026-10-17T19:09:03.690Z');
const ACTIVE = new Date('2026-10-16T20:00:00.000Z');

const ENV_KEYS = ['LICENSE_KEY_ENC_KEY', 'LICENSE_MASTER_KEY_PATH', 'LICENSE_MASTER_KEY_PREVIOUS_PATH'] as const;

describe('Licensing core (SQLite real)', () => {
  let db: TestDb;
  let svc: LicensesService;
  let savedEnv: Record<string, string | undefined>;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new LicensesService(db.prisma);
    // Trilha de segurança é best-effort e fora do escopo deste spec: injeta um
    // pool no-op para o fire-and-forget nunca tentar um banco real.
    __setSecurityEventSinkForTests({ write: async () => undefined });
    // @prisma/client carrega o .env de dev: fixa explicitamente o que os
    // testes dependem em vez de assumir ausência.
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    process.env.LICENSE_KEY_ENC_KEY = 'ab'.repeat(32);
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
    await db.prisma.licensingLicense.deleteMany();
  });

  const createLicense = (
    over: Partial<Prisma.LicensingLicenseUncheckedCreateInput> = {},
  ) =>
    db.prisma.licensingLicense.create({
      data: {
        id: REAL_LICENSE_ID,
        ownerType: 'PROMO',
        ownerId: 'promo:b38c083c',
        ownerLabel: 'TESTE',
        productId: 'aurum_tax_ncm',
        kind: 'trial',
        status: 'active',
        key_hash: 'deadbeef'.repeat(8),
        key_prefix: 'ABCD',
        key_last4: 'WXYZ',
        key_enc: 'v2.1.a.b.c.d',
        tokenVersion: 1,
        maxDevices: 3,
        issuedAt: ISSUED_AT,
        startsAt: ISSUED_AT,
        expiresAt: REAL_EXPIRES_AT,
        graceUntil: REAL_EXPIRES_AT,
        features: [{ code: 'F1', channel: 'WEB' }],
        createdAt: ISSUED_AT,
        updatedAt: ISSUED_AT,
        ...over,
      },
    });

  const addOutbox = (
    over: Partial<Prisma.LicensingOutboxEventUncheckedCreateInput> = {},
  ) =>
    db.prisma.licensingOutboxEvent.create({
      data: {
        id: randomUUID(),
        eventId: randomUUID(),
        aggregate: 'License',
        aggregateId: REAL_LICENSE_ID,
        type: 'LicenseIssued',
        payload: {},
        occurredAt: new Date('2026-10-16T18:18:27.272Z'),
        ...over,
      },
    });

  describe('D1 — licenseHistory deriva o status do RELÓGIO, não do tipo do evento', () => {
    it('licença expirada (expiresAt no passado) devolve status "expired" — não "active"', async () => {
      await createLicense();
      await addOutbox({ type: 'LicenseIssued', occurredAt: new Date('2026-10-16T18:18:27.272Z') });

      const entries = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);

      expect(entries).toHaveLength(1);
      // ESTE é o assert que reprova o bug D1.
      expect(entries[0].status).toBe('expired');
      expect(entries[0].status).not.toBe('active');
      // E o motivo fica auditável (cru vs derivado), não escondido.
      expect(entries[0].rawStatus).toBe('active');
      expect(entries[0].derivedFromClock).toBe(true);
      expect(entries[0].currentStatus).toBe('expired');
    });

    it('mesma licença lida ANTES do vencimento continua "active" (relógio, não evento)', async () => {
      await createLicense();
      await addOutbox({ type: 'LicenseIssued', occurredAt: new Date('2026-10-16T18:18:27.272Z') });
      const before = new Date('2026-10-17T00:00:00.000Z');
      const entries = await svc.licenseHistory(REAL_LICENSE_ID, before);
      expect(entries[0].status).toBe('active');
      expect(entries[0].derivedFromClock).toBe(false);
    });

    it('revogada continua "revoked" e encerrada-por-troca vira "replaced" (rótulos do front)', async () => {
      await createLicense({ status: 'revoked' });
      await addOutbox({ type: 'LicenseIssued', occurredAt: new Date('2026-10-10T10:00:00.000Z') });
      await addOutbox({
        type: 'LicenseRevoked',
        payload: { reason: 'cancelamento', replacedBy: 'lic-nova' },
        occurredAt: new Date('2026-10-11T10:00:00.000Z'),
      });
      const entries = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);
      expect(entries.map((e) => e.status)).toEqual(['expired', 'replaced']);
      const rev = entries[1];
      expect(rev.replacedBy).toBe('lic-nova');
      expect(rev.reason).toBe('cancelamento');
      expect(rev.endedAt).toBe('2026-10-11T10:00:00.000Z');
      expect(rev.current).toBe(true);
    });

    it('revogação SEM sucessora = "revoked" ("Revogada" no front)', async () => {
      await createLicense({ status: 'revoked' });
      await addOutbox({
        type: 'LicenseRevoked',
        payload: { reason: 'fraude' },
        occurredAt: new Date('2026-10-11T10:00:00.000Z'),
      });
      const entries = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);
      expect(entries[0].status).toBe('revoked');
    });

    it('suspensa continua "suspended" (terminal vence o relógio, como em effectiveStatus)', async () => {
      await createLicense({ status: 'suspended' });
      await addOutbox({
        type: 'LicenseSuspended',
        payload: { reason: 'inadimplencia' },
        occurredAt: new Date('2026-10-11T10:00:00.000Z'),
      });
      const entries = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);
      expect(entries[0].status).toBe('suspended');
    });

    it('eventos de outbox cobrem reativação e prorrogação (não ficaram invisíveis)', async () => {
      await createLicense();
      await addOutbox({ type: 'LicenseIssued', occurredAt: new Date('2026-10-01T10:00:00.000Z') });
      await addOutbox({ type: 'LicenseSuspended', occurredAt: new Date('2026-10-05T10:00:00.000Z') });
      await addOutbox({ type: 'LicenseResumed', occurredAt: new Date('2026-10-06T10:00:00.000Z') });
      await addOutbox({ type: 'LicenseExtended', occurredAt: new Date('2026-10-07T10:00:00.000Z') });
      // Tipo fora da trilha de licença: o filtro de LICENSE_HISTORY_TYPES o corta.
      await addOutbox({ type: 'DeviceLinked.v1', occurredAt: new Date('2026-10-08T10:00:00.000Z') });

      const entries = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);

      expect(LICENSE_OUTBOX_TYPES).toEqual(expect.arrayContaining(['LicenseExtended', 'LicenseResumed']));
      expect(LICENSE_HISTORY_TYPES).toEqual(expect.arrayContaining(['LicenseExtended', 'LicenseResumed']));
      expect(entries.map((e) => e.eventType)).toEqual([
        'LicenseIssued',
        'LicenseSuspended',
        'LicenseResumed',
        'LicenseExtended',
      ]);
      expect(entries[entries.length - 1].current).toBe(true);
      expect(entries.filter((e) => e.current)).toHaveLength(1);
    });

    it('sem evento algum: sintetiza a partir da linha (D4 — nunca devolve vazio p/ licença real)', async () => {
      await createLicense();
      const entries = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ status: 'expired', eventType: 'LicenseState', current: true });
    });
  });

  describe('D2 — licenseHistory carrega as datas com HORA + modalidade + origem', () => {
    it('devolve expiresAt/graceUntil/startsAt/kind/ownerLabel/productId', async () => {
      await createLicense();
      await addOutbox({ type: 'LicenseIssued', occurredAt: new Date('2026-10-16T18:18:27.272Z') });
      const [e] = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);

      // ISO-8601 completo: a UI formata com HORA, não só dia.
      expect(e.expiresAt).toBe('2026-10-17T00:18:27.271Z');
      expect(e.graceUntil).toBe('2026-10-17T00:18:27.271Z');
      expect(e.startsAt).toBe('2026-10-16T18:18:27.271Z');
      expect(e.kind).toBe('trial');
      expect(e.ownerLabel).toBe('TESTE');
      expect(e.ownerType).toBe('PROMO');
      expect(e.productId).toBe('aurum_tax_ncm');
      expect(e.keyMasked).toBe('AURUM-••••-••••-WXYZ');
      expect(e.occurredAt).toBe('2026-10-16T18:18:27.272Z');
    });

    it('campos originais do contrato com o BFF admin continuam presentes', async () => {
      await createLicense();
      await addOutbox();
      const [e] = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);
      for (const k of ['licenseId', 'keyMasked', 'status', 'reason', 'endedAt', 'replacedBy']) {
        expect(Object.keys(e)).toContain(k);
      }
      expect(e.licenseId).toBe(REAL_LICENSE_ID);
    });

    it('vitalícia devolve expiresAt/graceUntil null (UI mostra "sem expiração")', async () => {
      await createLicense({ kind: 'lifetime', expiresAt: null, graceUntil: null });
      await addOutbox();
      const [e] = await svc.licenseHistory(REAL_LICENSE_ID, NOW_AFTER_EXPIRY);
      expect(e.expiresAt).toBeNull();
      expect(e.graceUntil).toBeNull();
      expect(e.kind).toBe('lifetime');
      expect(e.status).toBe('active');
    });
  });

  describe('D5 — leitura mascarada inclui maxDevices e nunca vaza segredo', () => {
    it('getLicense traz maxDevices e omite key_hash/key_enc', async () => {
      await createLicense();
      const lic = await svc.getLicense(REAL_LICENSE_ID);
      expect(lic.maxDevices).toBe(3);
      expect((lic as Record<string, unknown>).key_hash).toBeUndefined();
      expect((lic as Record<string, unknown>).key_enc).toBeUndefined();
    });

    it('getLicense de id inexistente → 404', async () => {
      await expect(svc.getLicense('nao-existe')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('POST /v1/licenses/:id/extend — prorrogação in-place', () => {
    const ACTIVE_NOW = new Date('2026-10-16T20:00:00.000Z');

    it('prorroga na MESMA licença: preserva id, key_hash, key_enc e vínculos', async () => {
      const prev = await createLicense({
        kind: 'monthly',
        expiresAt: new Date('2026-11-16T20:00:00.000Z'),
        graceUntil: new Date('2026-11-19T20:00:00.000Z'),
      });
      const out = await svc.extendLicense(REAL_LICENSE_ID, 1, 'cortesia de suporte anual', 'admin:1', ACTIVE_NOW);

      expect(out.license.id).toBe(prev.id); // mesma licença
      expect(out.license.keyMasked).toBe('AURUM-••••-••••-WXYZ'); // mesma chave
      expect(out.previousExpiresAt).toBe('2026-11-16T20:00:00.000Z');
      expect(out.license.expiresAt).toEqual(new Date('2026-12-16T20:00:00.000Z'));
      // graceUntil = expiresAt + 3d (GRACE_MS)
      expect(out.license.graceUntil).toEqual(new Date(out.license.expiresAt!.getTime() + GRACE_MS));

      const row = await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: REAL_LICENSE_ID } });
      expect(row.key_hash).toBe(prev.key_hash);
      expect(row.key_enc).toBe(prev.key_enc);
      expect(row.id).toBe(prev.id);
      expect(row.expiresAt).toEqual(new Date('2026-12-16T20:00:00.000Z'));
      expect(row.graceUntil).toEqual(new Date('2026-12-19T20:00:00.000Z'));

      const ev = await db.prisma.licensingOutboxEvent.findFirstOrThrow({ where: { type: 'LicenseExtended' } });
      expect(ev.payload).toMatchObject({
        licenseId: REAL_LICENSE_ID,
        months: 1,
        reason: 'cortesia de suporte anual',
        actor: 'admin:1',
        previousExpiresAt: '2026-11-16T20:00:00.000Z',
        expiresAt: '2026-12-16T20:00:00.000Z',
      });
    });

    it('NÃO bumps tokenVersion (decisão: prorrogar soma direito, não tira)', async () => {
      await createLicense({ kind: 'monthly' });
      const out = await svc.extendLicense(REAL_LICENSE_ID, 3, 'renegociado com o cliente', 'admin:1', ACTIVE_NOW);
      expect(out.license.tokenVersion).toBe(1); // inalterado
      const row = await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: REAL_LICENSE_ID } });
      expect(row.tokenVersion).toBe(1);
      const ev = await db.prisma.licensingOutboxEvent.findFirstOrThrow({ where: { type: 'LicenseExtended' } });
      expect(ev.payload).toMatchObject({ tokenVersion: 1, months: 3 });
    });

    it('licença JÁ EXPIRADA pode ser prorrogada (caso de uso do bug) — conta de agora', async () => {
      await createLicense({ kind: 'monthly', expiresAt: REAL_EXPIRES_AT, graceUntil: REAL_EXPIRES_AT });
      const out = await svc.extendLicense(REAL_LICENSE_ID, 1, 'reemissao de chave vencida', 'admin:1', NOW_AFTER_EXPIRY);
      expect(out.license.status).toBe('active'); // volta a valer na mesma chave
      expect(out.license.id).toBe(REAL_LICENSE_ID);
      expect(out.license.expiresAt).toEqual(new Date('2026-11-17T19:09:03.690Z'));
    });

    it('prorrogar dentro da graça continua do vencimento anterior (sem buraco)', async () => {
      await createLicense({
        kind: 'monthly',
        expiresAt: new Date('2026-10-20T00:00:00.000Z'),
        graceUntil: new Date('2026-10-23T00:00:00.000Z'),
      });
      const out = await svc.extendLicense(
        REAL_LICENSE_ID, 1, 'prorrogado durante a janela de graca', 'admin:1',
        new Date('2026-10-18T00:00:00.000Z'),
      );
      expect(out.license.expiresAt).toEqual(new Date('2026-11-20T00:00:00.000Z'));
    });

    it('409 em revoked (terminal) sem tocar a linha nem o outbox', async () => {
      await createLicense({ status: 'revoked' });
      await expect(
        svc.extendLicense(REAL_LICENSE_ID, 1, 'tentativa indevida', 'admin:1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await db.prisma.licensingOutboxEvent.count()).toBe(0);
    });

    it('409 em lifetime (sem expiresAt) com código claro', async () => {
      await createLicense({ kind: 'lifetime', expiresAt: null, graceUntil: null });
      await expect(
        svc.extendLicense(REAL_LICENSE_ID, 1, 'tentativa em vitalicia', 'admin:1'),
      ).rejects.toMatchObject({ response: { code: 'LIFETIME_NO_EXTEND' } });
    });

    it('409 em pending_payment e 400 fora de 1..12 meses', async () => {
      await createLicense({ status: 'pending_payment' });
      await expect(
        svc.extendLicense(REAL_LICENSE_ID, 1, 'antes de pagar', 'admin:1'),
      ).rejects.toMatchObject({ response: { code: 'PENDING_NO_EXTEND' } });

      await db.prisma.licensingLicense.update({ where: { id: REAL_LICENSE_ID }, data: { status: 'active' } });
      for (const bad of [0, 13, 1.5]) {
        await expect(svc.extendLicense(REAL_LICENSE_ID, bad, 'meses invalidos', 'admin:1')).rejects.toThrow();
      }
    });

    it('UPDATE e outbox na MESMA transação: id inexistente não deixa evento', async () => {
      await expect(
        svc.extendLicense('lic-fantasma', 1, 'sem linha para atualizar', 'admin:1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(await db.prisma.licensingOutboxEvent.count()).toBe(0);
    });

    it('trial não herda graça extra (graceUntil = expiresAt, como calcExpiry)', async () => {
      await createLicense({ kind: 'trial' });
      const out = await svc.extendLicense(REAL_LICENSE_ID, 1, 'demo prorrogada', 'admin:1', ACTIVE_NOW);
      expect(out.license.graceUntil!.getTime()).toBe(out.license.expiresAt!.getTime());
    });
  });

  describe('resumeLicense emite outbox LicenseResumed (reativação visível no histórico)', () => {
    it('grava status active + insere LicenseResumed', async () => {
      await createLicense({
        status: 'suspended',
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        graceUntil: new Date('2027-01-04T00:00:00.000Z'),
      });
      const out = await svc.resumeLicense(REAL_LICENSE_ID, 'cliente quitou o debito', 'admin:1');
      expect(out.status).toBe('active');

      const row = await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: REAL_LICENSE_ID } });
      expect(row.status).toBe('active');
      const ev = await db.prisma.licensingOutboxEvent.findFirstOrThrow({ where: { type: 'LicenseResumed' } });
      expect(ev.payload).toMatchObject({ reason: 'cliente quitou o debito', actor: 'admin:1' });
    });
  });

  describe('mutação com outbox: suspend/revoke', () => {
    it('suspend grava status e LicenseSuspended; revoke bumpa tokenVersion e grava LicenseRevoked', async () => {
      await createLicense({
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        graceUntil: new Date('2027-01-04T00:00:00.000Z'),
      });
      await svc.suspendLicense(REAL_LICENSE_ID, 'inadimplencia', 'admin:1');
      let row = await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: REAL_LICENSE_ID } });
      expect(row.status).toBe('suspended');

      await db.prisma.licensingLicense.update({ where: { id: REAL_LICENSE_ID }, data: { status: 'active' } });
      await svc.revokeLicense(REAL_LICENSE_ID, 'fraude confirmada', 'admin:1', 'lic-nova');
      row = await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: REAL_LICENSE_ID } });
      expect(row.status).toBe('revoked');
      expect(row.tokenVersion).toBe(2);

      const types = (await db.prisma.licensingOutboxEvent.findMany()).map((e) => e.type).sort();
      expect(types).toEqual(['LicenseRevoked', 'LicenseSuspended']);
      const revoked = await db.prisma.licensingOutboxEvent.findFirstOrThrow({ where: { type: 'LicenseRevoked' } });
      expect(revoked.payload).toMatchObject({ tokenVersion: 2, replacedBy: 'lic-nova' });

      await expect(svc.revokeLicense(REAL_LICENSE_ID, 'de novo', 'admin:1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('mutate de id inexistente → 404 (P2025)', async () => {
      await expect(svc.resumeLicense('lic-fantasma', 'motivo qualquer', 'admin:1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('emissão: issueLicense / issueTrial / renewLicense', () => {
    it('issueLicense grava linha + LicenseIssued e devolve a chave em plaintext uma vez', async () => {
      const out = await svc.issueLicense(
        { ownerType: 'CUSTOMER', ownerId: 'cus-1', productId: 'P1', kind: 'monthly', ownerLabel: 'Acme' },
        'identity:u-1',
        new Date('2026-10-01T00:00:00.000Z'),
      );
      expect(out.key).toMatch(KEY_FORMAT);
      expect(out.license.keyMasked).toBe(`AURUM-••••-••••-${out.key.slice(-4)}`);

      const row = await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: out.license.id } });
      expect(row.key_hash).toBe(sha256Hex(out.key));
      expect(row.key_enc).not.toBeNull();
      expect(decryptLicenseKey(row.key_enc as string)).toBe(out.key);
      expect(row.status).toBe('active');
      expect(row.tokenVersion).toBe(1);

      const ev = await db.prisma.licensingOutboxEvent.findFirstOrThrow({ where: { type: 'LicenseIssued' } });
      expect(ev.payload).toMatchObject({ licenseId: row.id, actor: 'identity:u-1', ownerLabel: 'Acme' });
    });

    it('issueTrial emite lote PROMO com maxDevices e expiração de trial', async () => {
      const out = await svc.issueTrial(
        { productId: 'P1', qty: 2, maxDevices: 2, expiresInHours: 24, note: 'stand feira' },
        'identity:u-1',
        new Date('2026-10-01T00:00:00.000Z'),
      );
      expect(out.items).toHaveLength(2);
      expect(out.kind).toBe('trial');
      expect(out.expiresAt).toBe('2026-10-02T00:00:00.000Z');
      const rows = await db.prisma.licensingLicense.findMany();
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.ownerType === 'PROMO' && r.maxDevices === 2)).toBe(true);
      expect(await db.prisma.licensingOutboxEvent.count({ where: { type: 'LicenseIssued' } })).toBe(2);
    });

    it('renewLicense cria NOVA licença e registra LicenseRenewed com previousLicenseId', async () => {
      await createLicense({
        kind: 'monthly',
        expiresAt: new Date('2026-11-16T20:00:00.000Z'),
        graceUntil: new Date('2026-11-19T20:00:00.000Z'),
      });
      const out = await svc.renewLicense(REAL_LICENSE_ID, undefined, 'admin:1', ACTIVE);

      expect(out.previousLicenseId).toBe(REAL_LICENSE_ID);
      expect(out.license.id).not.toBe(REAL_LICENSE_ID);
      expect(await db.prisma.licensingLicense.count()).toBe(2);
      const ev = await db.prisma.licensingOutboxEvent.findFirstOrThrow({ where: { type: 'LicenseRenewed' } });
      expect(ev.payload).toMatchObject({ licenseId: out.license.id, previousLicenseId: REAL_LICENSE_ID });
    });
  });

  describe('issueFromPayment — claim-first idempotente', () => {
    const payment = {
      eventId: 'evt-pay-1',
      paymentId: 'pay-1',
      externalId: 'asaas-1',
      ownerType: 'CUSTOMER',
      ownerId: 'cus-1',
      productId: 'P1',
      billingInterval: 'MONTH',
      paidAt: '2026-10-01T00:00:00.000Z',
      amountCents: 1000,
      actor: 'system:payment-confirmed',
    };

    it('replay do mesmo eventId → { duplicate: true } sem 2ª licença/chave', async () => {
      const first = await svc.issueFromPayment(payment);
      expect(first.duplicate).toBe(false);
      expect(first.key).toMatch(KEY_FORMAT);

      const second = await svc.issueFromPayment(payment);
      expect(second).toEqual({ duplicate: true });

      expect(await db.prisma.licensingLicense.count()).toBe(1);
      expect(await db.prisma.licensingOutboxEvent.count({ where: { type: 'LicenseIssueClaim' } })).toBe(1);
      expect(await db.prisma.licensingOutboxEvent.count({ where: { type: 'LicenseIssued' } })).toBe(1);
    });

    it('com promoção: deriva a chave do prefixo base e grava ativação com comissão', async () => {
      await db.prisma.licensingPromotion.create({
        data: {
          id: 'promo-1',
          productId: 'P1',
          type: 'DISCOUNT',
          promoCode: 'AURUM-ABCD-EFGH-****',
          keyBasePrefix: 'AURUM-ABCD-EFGH-',
          keyBaseHash: 'f'.repeat(64),
          commissionPercent: 10,
          discountPercent: 5,
        },
      });
      const out = await svc.issueFromPayment({ ...payment, promotionId: 'promo-1' });
      expect(out.duplicate).toBe(false);
      expect(out.key!.startsWith('AURUM-ABCD-EFGH-')).toBe(true);

      const act = await db.prisma.licensingPromotionActivation.findFirstOrThrow();
      expect(act).toMatchObject({
        promotionId: 'promo-1',
        licenseId: out.license!.id,
        customerId: 'cus-1',
        amountPaidCents: 1000,
        commissionCents: 100,
        commissionStatus: 'PENDING',
      });
    });
  });

  describe('GET /v1/products/:code/licenses — listagem com status efetivo', () => {
    async function seedThree() {
      await createLicense({
        id: 'l-exp',
        key_hash: 'a'.repeat(64),
        status: 'active',
        expiresAt: REAL_EXPIRES_AT,
        graceUntil: REAL_EXPIRES_AT,
      });
      await createLicense({
        id: 'l-ok',
        key_hash: 'b'.repeat(64),
        status: 'active',
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        graceUntil: new Date('2027-01-04T00:00:00.000Z'),
      });
      await createLicense({
        id: 'l-rev',
        key_hash: 'c'.repeat(64),
        status: 'revoked',
      });
    }

    it('sem filtro devolve todas com status DERIVADO + paginação', async () => {
      await seedThree();
      const out = await svc.listProductLicenses('aurum_tax_ncm', { limit: 10 }, NOW_AFTER_EXPIRY);
      expect(out.total).toBe(3);
      expect(Object.fromEntries(out.items.map((i) => [i.id, i.status]))).toEqual({
        'l-exp': 'expired',
        'l-ok': 'active',
        'l-rev': 'revoked',
      });
      expect(out.items[0].maxDevices).toBe(3);
      expect((out.items[0] as Record<string, unknown>).key_hash).toBeUndefined();
      expect((out.items[0] as Record<string, unknown>).key_enc).toBeUndefined();
    });

    it('filtro de status vai AO banco (não em memória pós-LIMIT: página mentirosa)', async () => {
      await seedThree();
      const out = await svc.listProductLicenses('aurum_tax_ncm', { status: 'expired' }, NOW_AFTER_EXPIRY);
      expect(out.total).toBe(1);
      expect(out.items.map((i) => i.id)).toEqual(['l-exp']);
    });

    it('status inválido → 400 (não vira filtro silencioso)', async () => {
      await expect(
        svc.listProductLicenses('aurum_tax_ncm', { status: 'ACTIVE' }, NOW_AFTER_EXPIRY),
      ).rejects.toThrow();
    });

    it('paginação: offset/limit e hasMore coerentes com o total', async () => {
      await seedThree();
      const out = await svc.listProductLicenses('aurum_tax_ncm', { limit: 1, offset: 1 }, NOW_AFTER_EXPIRY);
      expect(out.items).toHaveLength(1);
      expect(out.limit).toBe(1);
      expect(out.offset).toBe(1);
      expect(out.hasMore).toBe(true);
    });
  });

  describe('listLicenses', () => {
    it('exige ao menos um filtro (sem dump)', async () => {
      await expect(svc.listLicenses(undefined, undefined, {})).rejects.toThrow();
    });

    it('filtra por titular/produto e por status efetivo', async () => {
      await createLicense({
        id: 'l1',
        ownerType: 'CUSTOMER',
        ownerId: 'u1',
        productId: 'P1',
        key_hash: '1'.repeat(64),
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        graceUntil: new Date('2027-01-04T00:00:00.000Z'),
      });
      await createLicense({
        id: 'l2',
        ownerType: 'CUSTOMER',
        ownerId: 'u1',
        productId: 'P1',
        key_hash: '2'.repeat(64),
        expiresAt: REAL_EXPIRES_AT,
        graceUntil: REAL_EXPIRES_AT,
      });
      const all = await svc.listLicenses('CUSTOMER', 'u1', {}, NOW_AFTER_EXPIRY);
      expect(all).toHaveLength(2);
      const expired = await svc.listLicenses('CUSTOMER', 'u1', { status: 'expired' }, NOW_AFTER_EXPIRY);
      expect(expired.map((l) => l.id)).toEqual(['l2']);
      const byProduct = await svc.listLicenses(undefined, undefined, { productId: 'P1' }, NOW_AFTER_EXPIRY);
      expect(byProduct).toHaveLength(2);
    });
  });

  describe('effectiveStatus — fronteira (exatamente expiresAt / graceUntil)', () => {
    const base = { status: 'active', expiresAt: REAL_EXPIRES_AT, graceUntil: null as Date | null };
    it('exatamente expiresAt → "active" (boundary inclusiva)', () => {
      expect(effectiveStatus(base, REAL_EXPIRES_AT)).toBe('active');
    });
    it('1ms depois de expiresAt sem graça → "expired"', () => {
      expect(effectiveStatus(base, new Date(REAL_EXPIRES_AT.getTime() + 1))).toBe('expired');
    });
    it('exatamente graceUntil → "grace"', () => {
      const g = new Date(REAL_EXPIRES_AT.getTime() + 60_000);
      const row = { status: 'active', expiresAt: REAL_EXPIRES_AT, graceUntil: g };
      expect(effectiveStatus(row, g)).toBe('grace');
    });
    it('1ms depois de graceUntil → "expired"', () => {
      const g = new Date(REAL_EXPIRES_AT.getTime() + 60_000);
      const row = { status: 'active', expiresAt: REAL_EXPIRES_AT, graceUntil: g };
      expect(effectiveStatus(row, new Date(g.getTime() + 1))).toBe('expired');
    });
    it('terminais nunca regridem por tempo', () => {
      for (const s of ['suspended', 'revoked', 'pending_payment'] as const) {
        expect(effectiveStatus({ status: s, expiresAt: REAL_EXPIRES_AT, graceUntil: REAL_EXPIRES_AT }, NOW_AFTER_EXPIRY)).toBe(s);
      }
    });
  });

  describe('statusSqlPredicate — status persistido vs derivado', () => {
    const now = '2026-10-17T19:09:03.690Z';
    it.each([
      ['pending_payment', `status = 'pending_payment'`],
      ['suspended', `status = 'suspended'`],
      ['revoked', `status = 'revoked'`],
    ])('persistido %s → igualdade exata', (status, want) => {
      expect(statusSqlPredicate(status, now)).toBe(want);
    });

    it('active = cru active E não vencido (vitalícia inclusa), boundary inclusiva', () => {
      const p = statusSqlPredicate('active', '$1');
      expect(p).toContain(`status = 'active'`);
      expect(p).toContain(`"expiresAt" IS NULL OR "expiresAt" >= $1`);
    });

    it('grace = venceu mas dentro da janela (boundary inclusiva)', () => {
      const p = statusSqlPredicate('grace', '$1');
      expect(p).toContain(`"expiresAt" < $1`);
      expect(p).toContain(`"graceUntil" >= $1`);
    });

    it('expired = venceu E sem graça (ou graça vencida)', () => {
      const p = statusSqlPredicate('expired', '$1');
      expect(p).toContain(`"expiresAt" < $1`);
      expect(p).toContain(`"graceUntil" IS NULL OR "graceUntil" < $1`);
    });

    it('status desconhecido → 400 (não vira SQL silencioso)', () => {
      expect(() => statusSqlPredicate('ACTIVE', now)).toThrow();
      expect(() => statusSqlPredicate("' OR 1=1", now)).toThrow();
    });
  });
});
