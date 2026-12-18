import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { CreateProductDto } from './dto';
import { normalizePlatforms, ProductsService } from './products.service';

jest.setTimeout(30_000);

// Banco SQLite real: cada assert prova algo observável (valor persistido) —
// nada de mock que "passa sem provar".
function bodyPipe(): ValidationPipe {
  return new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
}
const BODY_META = { type: 'body' as const, metatype: CreateProductDto };

describe('ProductsService platforms + deliveryMode (SQLite real)', () => {
  let db: TestDb;
  let svc: ProductsService;

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.productsProduct.deleteMany();
    svc = new ProductsService(db.prisma);
  });

  it('normaliza platforms: dedup, trim e ordem CANÔNICA do catálogo (não a de chegada)', async () => {
    const created = await svc.createProduct({
      code: 'AURUM_X',
      name: 'Aurum X',
      slug: 'aurum-x',
      // fora de ordem, com repetição: web, windows, linux, windows
      platforms: ['web', 'windows', 'linux', 'windows'],
    });
    // Ordem canônica = windows, macos, linux, web, apple (PRODUCT_PLATFORM_IDS).
    expect(created.platforms).toEqual(['windows', 'linux', 'web']);
    const row = await db.prisma.productsProduct.findUniqueOrThrow({ where: { code: 'AURUM_X' } });
    expect(row.platforms).toEqual(['windows', 'linux', 'web']);
  });

  it('trim normaliza slug com espaço e dedup mantém um só exemplar', () => {
    expect(normalizePlatforms([' macos ', 'macos', 'apple'])).toEqual(['macos', 'apple']);
  });

  it('deliveryMode: OFFLINE é o default quando omitido; HYBRID é persistido quando enviado', async () => {
    const off = await svc.createProduct({ code: 'AURUM_OFF', name: 'Off', slug: 'aurum-off' });
    expect(off.deliveryMode).toBe('OFFLINE');

    const hybrid = await svc.createProduct({
      code: 'AURUM_HYB',
      name: 'Hybrid',
      slug: 'aurum-hyb',
      deliveryMode: 'HYBRID',
    });
    expect(hybrid.deliveryMode).toBe('HYBRID');
    expect((await db.prisma.productsProduct.findUniqueOrThrow({ where: { code: 'AURUM_HYB' } })).deliveryMode).toBe(
      'HYBRID',
    );
  });

  it('slug fora do catálogo é rejeitado (fail-closed) e NUNCA chega ao INSERT', async () => {
    await expect(
      svc.createProduct({
        code: 'AURUM_X',
        name: 'Aurum X',
        slug: 'aurum-x',
        platforms: ['windows', 'android'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Prova do fail-closed: banco intocado (nada "aceito e ignorado").
    expect(await db.prisma.productsProduct.count()).toBe(0);
  });

  it('list/get trazem platforms + deliveryMode', async () => {
    await svc.createProduct({
      code: 'AURUM_X',
      name: 'Aurum X',
      slug: 'aurum-x',
      platforms: ['windows', 'web'],
      deliveryMode: 'HYBRID',
    });
    const listed = await svc.listProducts();
    expect(listed[0].platforms).toEqual(['windows', 'web']);
    expect(listed[0].deliveryMode).toBe('HYBRID');

    const detail = await svc.getProduct('AURUM_X');
    expect(detail.platforms).toEqual(['windows', 'web']);
    expect(detail.deliveryMode).toBe('HYBRID');
  });
});

describe('CreateProductDto platforms + deliveryMode (ValidationPipe real)', () => {
  const base = { code: 'AURUM_X', name: 'Aurum X', slug: 'aurum-x' };

  it('aceita as 5 plataformas do catálogo, com dedup no service', async () => {
    const dto = await bodyPipe().transform({ ...base, platforms: ['apple', 'web', 'linux', 'macos', 'windows'] }, BODY_META);
    expect((dto as CreateProductDto).platforms).toEqual(['apple', 'web', 'linux', 'macos', 'windows']);
  });

  it('rejeita slug desconhecido com 400 (BadRequestException)', async () => {
    await expect(
      bodyPipe().transform({ ...base, platforms: ['windows', 'android'] }, BODY_META),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejeita slug com caixa alta (o catálogo é minúsculo e fail-closed)', async () => {
    await expect(
      bodyPipe().transform({ ...base, platforms: ['Windows'] }, BODY_META),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejeita deliveryMode fora de OFFLINE|HYBRID', async () => {
    await expect(
      bodyPipe().transform({ ...base, deliveryMode: 'STREAMING' }, BODY_META),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('omite os dois campos sem quebrar criação (back-compat de payload antigo)', async () => {
    const dto = await bodyPipe().transform({ ...base }, BODY_META);
    expect((dto as CreateProductDto).platforms).toBeUndefined();
    expect((dto as CreateProductDto).deliveryMode).toBeUndefined();
  });
});
