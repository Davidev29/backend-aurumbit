import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { ProductsService } from './products.service';

jest.setTimeout(30_000);

describe('ProductsService machinesAllowed + images (SQLite real)', () => {
  let db: TestDb;
  let svc: ProductsService;

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.productsProductImage.deleteMany();
    await db.prisma.productsProduct.deleteMany();
    svc = new ProductsService(db.prisma);
  });

  it('create/list/get retornam machinesAllowed; get inclui images com url', async () => {
    const created = await svc.createProduct({
      code: 'AURUM_X',
      name: 'Aurum X',
      slug: 'aurum-x',
      machinesAllowed: 7,
    });
    expect(created.machinesAllowed).toBe(7);

    const listed = await svc.listProducts();
    expect(listed.map((p) => p.code)).toEqual(['AURUM_X']);
    expect(listed[0].machinesAllowed).toBe(7);

    await db.prisma.productsProductImage.create({
      data: {
        productId: created.id,
        filename: 'u.png',
        originalName: 'u.png',
        mime: 'image/png',
        sizeBytes: 12,
      },
    });
    const detail = await svc.getProduct('AURUM_X');
    expect(detail.machinesAllowed).toBe(7);
    expect(detail.images).toHaveLength(1);
    expect(detail.images[0]).toMatchObject({
      filename: 'u.png',
      originalName: 'u.png',
      mime: 'image/png',
      size: 12,
      url: '/v1/product-images/u.png',
    });
  });
});
