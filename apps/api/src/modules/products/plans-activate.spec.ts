import { ConflictException, NotFoundException } from '@nestjs/common';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { PlansService } from './plans.service';

jest.setTimeout(30_000);

describe('PlansService.activatePlan (idempotente, SQLite real)', () => {
  let db: TestDb;
  let svc: PlansService;

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.productsPlanFeature.deleteMany();
    await db.prisma.productsProductPlan.deleteMany();
    await db.prisma.productsProduct.deleteMany();
    const product = await db.prisma.productsProduct.create({
      data: { code: 'AURUM_TERMINAL', name: 'Aurum Terminal', slug: 'aurum-terminal' },
    });
    await db.prisma.productsProductPlan.create({
      data: {
        id: 'plan-1',
        productId: product.id,
        code: 'TERMINAL_PRO_MONTHLY',
        name: 'Terminal Pro Mensal',
        priceCents: 9900,
        billingInterval: 'MONTH',
        validFrom: new Date('2026-10-01T00:00:00.000Z'),
        status: 'DRAFT',
      },
    });
    svc = new PlansService(db.prisma);
  });

  it('DRAFT → ACTIVE responde a linha; 2ª chamada (ACTIVE) sem erro', async () => {
    const first = await svc.activatePlan('plan-1');
    expect(first.status).toBe('ACTIVE');
    expect(first.id).toBe('plan-1');
    expect(first.productCode).toBe('AURUM_TERMINAL');

    const second = await svc.activatePlan('plan-1');
    expect(second.status).toBe('ACTIVE');
  });

  it('inexistente → 404', async () => {
    await expect(svc.activatePlan('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('arquivado → 409 (imutabilidade: linha fechada não reativa)', async () => {
    await db.prisma.productsProductPlan.update({ where: { id: 'plan-1' }, data: { status: 'ARCHIVED' } });
    await expect(svc.activatePlan('plan-1')).rejects.toBeInstanceOf(ConflictException);
  });
});
