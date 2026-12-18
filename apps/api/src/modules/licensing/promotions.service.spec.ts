import { NotFoundException } from '@nestjs/common';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { PromotionsService } from './promotions.service';

// Integração real com SQLite/Prisma (sem mock de SQL) para a promoção
// comercial: criação com clamp, listagem por produto, validação e busca.
jest.setTimeout(30_000);

describe('PromotionsService (SQLite real)', () => {
  let db: TestDb;
  let svc: PromotionsService;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new PromotionsService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.licensingPromotionActivation.deleteMany();
    await db.prisma.licensingPromotion.deleteMany();
  });

  it('create persiste código parcial, prefixo base e hash da chave completa (clamp 0..100)', async () => {
    const promo = await svc.create({
      productId: 'P1',
      type: 'DISCOUNT',
      discountPercent: 150,
      commissionPercent: -5,
      maxDevices: 2,
      note: 'campanha',
    });
    expect(promo.promoCode).toMatch(/^AURUM-[A-Z0-9]{4}-[A-Z0-9]{4}-\*{4}$/);
    expect(promo.discountPercent).toBe(100); // clamp
    expect(promo.commissionPercent).toBe(0); // clamp
    expect(promo.maxDevices).toBe(2);
    expect(promo.status).toBe('ACTIVE');
    expect(promo.keyBasePrefix).toBe(promo.promoCode.slice(0, promo.promoCode.length - 4));
    expect(promo.keyBaseHash).toMatch(/^[0-9a-f]{64}$/);

    const row = await db.prisma.licensingPromotion.findUniqueOrThrow({ where: { id: promo.id } });
    expect(row.promoCode).toBe(promo.promoCode);
  });

  it('BONUS zera desconto/comissão e usa maxDevices default 1', async () => {
    const promo = await svc.create({ productId: 'P1', type: 'BONUS', discountPercent: 50, commissionPercent: 50 });
    expect(promo.type).toBe('BONUS');
    expect(promo.discountPercent).toBe(0);
    expect(promo.commissionPercent).toBe(0);
    expect(promo.maxDevices).toBe(1);
  });

  it('listByProduct filtra pelo produto e ordena por createdAt desc', async () => {
    const a = await svc.create({ productId: 'P1', type: 'BONUS' });
    const b = await svc.create({ productId: 'P1', type: 'BONUS' });
    await svc.create({ productId: 'P2', type: 'BONUS' });
    await db.prisma.licensingPromotion.update({
      where: { id: a.id },
      data: { createdAt: new Date('2026-01-01T00:00:00Z') },
    });
    await db.prisma.licensingPromotion.update({
      where: { id: b.id },
      data: { createdAt: new Date('2026-02-01T00:00:00Z') },
    });

    const list = await svc.listByProduct('P1');
    expect(list.map((p) => p.id)).toEqual([b.id, a.id]);
  });

  it('validateCode: válido devolve a promoção; inativo e expirado → 404', async () => {
    const promo = await svc.create({ productId: 'P1', type: 'BONUS', expiresInHours: 1 });
    await expect(svc.validateCode(promo.promoCode)).resolves.toMatchObject({ id: promo.id });

    // Expirado: envelhece o createdAt além da validade em horas.
    await db.prisma.licensingPromotion.update({
      where: { id: promo.id },
      data: { createdAt: new Date(Date.now() - 2 * 3600_000) },
    });
    await expect(svc.validateCode(promo.promoCode)).rejects.toBeInstanceOf(NotFoundException);

    // Inativo: some do filtro status=ACTIVE.
    await db.prisma.licensingPromotion.update({
      where: { id: promo.id },
      data: { status: 'PAUSED', createdAt: new Date() },
    });
    await expect(svc.validateCode(promo.promoCode)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('get: encontrado; id inexistente → 404', async () => {
    const promo = await svc.create({ productId: 'P1', type: 'BONUS' });
    await expect(svc.get(promo.id)).resolves.toMatchObject({ id: promo.id });
    await expect(svc.get('nao-existe')).rejects.toBeInstanceOf(NotFoundException);
  });
});
