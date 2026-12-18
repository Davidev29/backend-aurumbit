import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { AccessEvaluatorService } from './access-evaluator.service';

jest.setTimeout(30_000);

const NOW = new Date('2026-10-17T19:09:03.690Z');
const DAY = 86_400_000;
const days = (n: number) => new Date(NOW.getTime() + n * DAY);

describe('evaluateLicenses (detector, SQLite real)', () => {
  let db: TestDb;
  let svc: AccessEvaluatorService;

  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  beforeEach(async () => {
    await db.prisma.licensingLicense.deleteMany();
    svc = new AccessEvaluatorService(db.prisma);
  });

  const license = (id: string, over: Record<string, unknown> = {}) =>
    db.prisma.licensingLicense.create({
      data: {
        id,
        ownerType: 'CUSTOMER',
        ownerId: 'c1',
        productId: 'p1',
        key_hash: `k-${id}`,
        key_prefix: 'A',
        key_last4: '0001',
        ...over,
      },
    });

  it('conta só licença ativa vencida ALÉM da graça', async () => {
    await license('l1', { status: 'active', expiresAt: days(-1), graceUntil: days(-1) }); // vencida sem graça → conta
    await license('l2', { status: 'active', expiresAt: days(-5), graceUntil: days(-1) }); // passou da graça → conta
    await license('l3', { status: 'active', expiresAt: days(-1), graceUntil: days(1) }); // ainda em graça → não
    await license('l4', { status: 'active', expiresAt: days(5) }); // vigente → não
    await license('l5', { status: 'suspended', expiresAt: days(-5), graceUntil: days(-1) }); // não-ativa → não
    await license('l6', { status: 'active', expiresAt: null }); // vitalícia → não

    const out = await svc.evaluateLicenses(NOW);
    expect(out).toEqual({ evaluatedAt: NOW.toISOString(), skipped: false, toExpired: 2 });
  });

  it('é detector: NÃO grava status derivado na licença', async () => {
    await license('l1', { status: 'active', expiresAt: days(-5), graceUntil: days(-1) });
    await svc.evaluateLicenses(NOW);
    expect((await db.prisma.licensingLicense.findUniqueOrThrow({ where: { id: 'l1' } })).status).toBe('active');
  });

  it('erro no banco → skipped com motivo, sem propagar', async () => {
    const spy = jest.spyOn(db.prisma.licensingLicense, 'count').mockRejectedValueOnce(new Error('boom'));
    const out = await svc.evaluateLicenses(NOW);
    expect(out).toMatchObject({ skipped: true, toExpired: 0 });
    expect(out.reason).toMatch(/sweep licensing falhou/);
    spy.mockRestore();
  });
});

describe('evaluate (transições de vigência, SQLite real)', () => {
  let db: TestDb;
  let svc: AccessEvaluatorService;

  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  beforeEach(async () => {
    await db.prisma.accessEntitlement.deleteMany();
    await db.prisma.accessBonusGrant.deleteMany();
    await db.prisma.accessContract.deleteMany();
    svc = new AccessEvaluatorService(db.prisma);
  });

  const entitlement = (featureCode: string, over: Record<string, unknown> = {}) =>
    db.prisma.accessEntitlement.create({
      data: {
        ownerType: 'CUSTOMER',
        ownerId: 'c1',
        productId: 'p1',
        featureCode,
        origin: 'LICENSE',
        originId: `lic-${featureCode}`,
        priority: 30,
        status: 'ACTIVE',
        ...over,
      },
    });

  it('ACTIVE vencido: entra em GRACE dentro da graça e vira EXPIRED depois dela', async () => {
    await entitlement('F1', { expiresAt: days(-1), graceUntil: days(1) });
    await entitlement('F2', { expiresAt: days(-1), graceUntil: days(-1) });
    await entitlement('F3', { expiresAt: days(-1), graceUntil: null });
    await entitlement('F4', { expiresAt: days(1) });
    await entitlement('F5', { expiresAt: days(-1), graceUntil: days(1), status: 'SUSPENDED' });

    const out = await svc.evaluate(NOW);
    expect(out).toMatchObject({ entitlementsToGrace: 1, entitlementsToExpired: 2 });
    const byCode = Object.fromEntries(
      (await db.prisma.accessEntitlement.findMany()).map((r) => [r.featureCode, r.status]),
    );
    expect(byCode).toEqual({ F1: 'GRACE', F2: 'EXPIRED', F3: 'EXPIRED', F4: 'ACTIVE', F5: 'SUSPENDED' });
  });

  it('bonus, contrato e item vencidos viram EXPIRED; vitalícios ficam', async () => {
    await db.prisma.accessBonusGrant.createMany({
      data: [
        { ownerType: 'CUSTOMER', ownerId: 'c1', reason: 'cortesia de teste', endsAt: days(-1), grantedBy: 'admin-1' },
        { ownerType: 'CUSTOMER', ownerId: 'c1', reason: 'vitalícia de teste', endsAt: null, grantedBy: 'admin-1' },
      ],
    });
    await db.prisma.accessContract.createMany({
      data: [
        { id: 'ctr-1', ownerType: 'CUSTOMER', ownerId: 'c1', status: 'ACTIVE', endsAt: days(-1) },
        { id: 'ctr-2', ownerType: 'CUSTOMER', ownerId: 'c1', status: 'ACTIVE', endsAt: null },
      ],
    });
    await db.prisma.accessContractItem.createMany({
      data: [
        { id: 'it-1', contractId: 'ctr-1', planId: 'pl1', productId: 'p1', unitPriceCents: 100, status: 'ACTIVE', endsAt: days(-1) },
        { id: 'it-2', contractId: 'ctr-1', planId: 'pl1', productId: 'p1', unitPriceCents: 100, status: 'PENDING_PAYMENT', endsAt: days(-1) },
        { id: 'it-3', contractId: 'ctr-2', planId: 'pl1', productId: 'p1', unitPriceCents: 100, status: 'ACTIVE', endsAt: null },
      ],
    });

    const out = await svc.evaluate(NOW);
    expect(out).toMatchObject({ bonusToExpired: 1, contractsToExpired: 1, itemsToExpired: 2 });
    expect(await db.prisma.accessBonusGrant.count({ where: { status: 'EXPIRED' } })).toBe(1);
    expect((await db.prisma.accessContract.findUniqueOrThrow({ where: { id: 'ctr-2' } })).status).toBe('ACTIVE');
    expect((await db.prisma.accessContractItem.findUniqueOrThrow({ where: { id: 'it-3' } })).status).toBe('ACTIVE');
  });
});
