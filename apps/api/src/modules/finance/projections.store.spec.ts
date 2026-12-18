import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import {
  DEFAULT_PREMISES,
  SUPPORTED_TZ,
  computeProjection,
  hashPremises,
  type ProjectionInputs,
  type ProjectionScope,
} from './projections.compute';
import { PrismaProjectionSnapshotStore, snapshotIdOf } from './projections.store';
import { projectionMarkerIdOf } from './sync.service';

// Integração real com SQLite/Prisma: o store grava no model
// FinanceProjectionSnapshot do schema único. Regressão que este spec guarda:
// scope NÃO é único (2 períodos do mesmo scope coexistem) e o marcador do
// sync arbitra pela PK id, sem colidir com o composto do core.
jest.setTimeout(30_000);

const EMPTY_INPUTS: ProjectionInputs = {
  receivables: [],
  payables: [],
  subscriptions: [],
  transactions: [],
};

function snapshot(scope: ProjectionScope, refDate: string) {
  return computeProjection({ scope, refDate, tz: SUPPORTED_TZ, inputs: EMPTY_INPUTS });
}

describe('ProjectionSnapshotStore (Prisma/SQLite real)', () => {
  let db: TestDb;
  let store: PrismaProjectionSnapshotStore;

  beforeAll(async () => {
    db = await createTestDb();
    store = new PrismaProjectionSnapshotStore(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.financeProjectionSnapshot.deleteMany();
  });

  it('2 períodos do mesmo scope coexistem (regressão do 500/23505)', async () => {
    const premisesHash = hashPremises(DEFAULT_PREMISES);
    await store.upsert(snapshot('monthly', '2026-11-15'));
    await store.upsert(snapshot('monthly', '2026-12-15'));

    expect((await store.find('monthly', '2026-11-15', premisesHash))?.refDate).toBe('2026-11-15');
    expect((await store.find('monthly', '2026-12-15', premisesHash))?.refDate).toBe('2026-12-15');
    const rows = await db.prisma.financeProjectionSnapshot.findMany({ orderBy: { refDate: 'asc' } });
    expect(rows.map((r) => r.id)).toEqual([
      snapshotIdOf('monthly', '2026-11-15', premisesHash),
      snapshotIdOf('monthly', '2026-12-15', premisesHash),
    ]);
  });

  it('3 scopes do mesmo refDate coexistem; re-upsert da mesma chave atualiza (idempotente)', async () => {
    const refDate = '2026-11-15';
    for (const scope of ['monthly', 'quarterly', 'annual'] as const) {
      await store.upsert(snapshot(scope, refDate));
    }
    expect(await db.prisma.financeProjectionSnapshot.count()).toBe(3);

    const again = snapshot('monthly', refDate);
    again.totals.previstoReceita = 4242;
    await store.upsert(again);

    expect(await db.prisma.financeProjectionSnapshot.count()).toBe(3); // mesma chave → update, não duplica
    const row = await db.prisma.financeProjectionSnapshot.findFirstOrThrow({ where: { scope: 'monthly' } });
    expect((row.payload as { totals: { previstoReceita: number } }).totals.previstoReceita).toBe(4242);
    expect((await store.find('monthly', refDate, hashPremises(DEFAULT_PREMISES)))?.totals.previstoReceita).toBe(4242);
  });

  it('marcador do sync: 1 linha por namespace, arbitrado pela PK id', async () => {
    const marker = (scope: string) =>
      db.prisma.financeProjectionSnapshot.upsert({
        where: { id: projectionMarkerIdOf(scope) },
        create: { id: projectionMarkerIdOf(scope), scope, valid: false, invalidatedAt: new Date() },
        update: { valid: false, invalidatedAt: new Date() },
      });

    await marker('global');
    await marker('global'); // outro evento do mesmo namespace
    await marker('org:abc');

    const rows = await db.prisma.financeProjectionSnapshot.findMany({ orderBy: { scope: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.scope)).toEqual(['global', 'org:abc']);
    expect(rows[0].id).toBe(projectionMarkerIdOf('global'));
    expect(rows[0].id).not.toBe(projectionMarkerIdOf('org:abc'));
    // Marcador não tem período → NULL não colide com o composto do core.
    expect(rows.every((r) => r.refDate === null && r.premisesHash === null)).toBe(true);
  });

  it('invalidateRange apaga só o período sobreposto (2 períodos do mesmo scope)', async () => {
    const nov = snapshot('monthly', '2026-11-15');
    const dez = snapshot('monthly', '2026-12-15');
    await store.upsert(nov);
    await store.upsert(dez);

    await expect(store.invalidateRange(nov.period.start, nov.period.end)).resolves.toBe(1);

    const rows = await db.prisma.financeProjectionSnapshot.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].refDate).toBe('2026-12-15');
    expect(await store.find('monthly', '2026-11-15', hashPremises(DEFAULT_PREMISES))).toBeNull();
  });

  it('find devolve o payload gravado com storedAt ISO', async () => {
    const snap = snapshot('monthly', '2026-11-15');
    await store.upsert(snap);

    const found = await store.find('monthly', '2026-11-15', snap.premisesHash);
    expect(found?.totals).toEqual(snap.totals);
    expect(new Date(found!.storedAt).toISOString()).toBe(found!.storedAt);
  });
});
