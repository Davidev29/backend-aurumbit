import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { JwtService } from '../../common/auth/jwt.service';
import { InMemorySessionLookup, SESSION_LOOKUP } from '../../common/auth/session-lookup.port';
import { GuardsModule } from '../../common/guards/guards.module';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PlansService } from './plans.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

jest.setTimeout(30_000);

/**
 * Contrato HTTP de `PATCH|PUT /v1/products/:code` (guard + pipe + rota + service).
 *
 * App Nest de teste com o MESMO `ValidationPipe` global de `main.ts` e o banco
 * SQLite real (migration baseline num arquivo temporário). O que este arquivo
 * prova que o spec do service não prova: que a rota existe com o verbo certo,
 * que o `AdminStubGuard` está ligado nas duas, e que o `code` no corpo volta
 * como 400 COM O MOTIVO (não o genérico do forbid).
 */
describe('ProductsController PATCH/PUT (contrato HTTP)', () => {
  let app: INestApplication;
  let db: TestDb;
  let jwt: JwtService;
  let sessions: InMemorySessionLookup;
  let adminToken: string;
  let noRoleToken: string;
  const HOUR = 3_600_000;

  const product = () => db.prisma.productsProduct.findUniqueOrThrow({ where: { code: 'AURUM_X' } });

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.productsProductImage.deleteMany();
    await db.prisma.productsProductVersion.deleteMany();
    await db.prisma.productsProduct.deleteMany();
    await db.prisma.productsProduct.create({
      data: {
        code: 'AURUM_X',
        name: 'Aurum X',
        slug: 'aurum-x',
        platforms: ['windows'],
        machinesAllowed: 3,
      },
    });
    await db.prisma.productsProduct.create({
      data: { code: 'AURUM_PRO', name: 'Aurum Pro', slug: 'aurum-pro' },
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [GuardsModule],
      controllers: [ProductsController],
      providers: [
        { provide: PrismaService, useValue: db.prisma },
        ProductsService,
        PlansService,
      ],
    })
      .overrideProvider(SESSION_LOOKUP)
      .useClass(InMemorySessionLookup)
      .compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    jwt = moduleFixture.get(JwtService);
    sessions = moduleFixture.get(SESSION_LOOKUP) as InMemorySessionLookup;
    sessions.seed({ id: 'sid-ok', identityId: 'user-1', status: 'ACTIVE', expiresAt: new Date(Date.now() + HOUR) });
    adminToken = jwt.sign({
      sub: 'user-1',
      sid: 'sid-ok',
      amr: ['pwd', 'mfa'],
      email_verified: true,
      roles: ['STAFF_ADMIN'],
    } as never);
    noRoleToken = jwt.sign({
      sub: 'user-1',
      sid: 'sid-ok',
      amr: ['pwd'],
      email_verified: true,
      roles: [],
    } as never);
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it('sem token → 401 nas duas escritas (guard ligado)', async () => {
    await request(app.getHttpServer()).patch('/v1/products/AURUM_X').send({ name: 'X' }).expect(401);
    await request(app.getHttpServer())
      .put('/v1/products/AURUM_X')
      .send({ name: 'X', slug: 'x', description: null, machinesAllowed: 1, platforms: ['web'], deliveryMode: 'OFFLINE' })
      .expect(401);
    expect((await product()).name).toBe('Aurum X');
  });

  it('token sem role STAFF_ADMIN → 403 nas duas escritas', async () => {
    await request(app.getHttpServer()).patch('/v1/products/AURUM_X').set('Authorization', `Bearer ${noRoleToken}`).send({ name: 'X' }).expect(403);
    await request(app.getHttpServer())
      .put('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${noRoleToken}`)
      .send({ name: 'X', slug: 'x', description: null, machinesAllowed: 1, platforms: ['web'], deliveryMode: 'OFFLINE' })
      .expect(403);
    expect((await product()).name).toBe('Aurum X');
  });

  it('PATCH parcial → 200 com o detalhe completo e só o enviado gravado', async () => {
    const res = await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Aurum X Plus' })
      .expect(200);

    expect(res.body).toMatchObject({
      code: 'AURUM_X',
      name: 'Aurum X Plus',
      slug: 'aurum-x',
      machinesAllowed: 3,
      versions: [],
      images: [],
    });
    const row = await product();
    expect(row.name).toBe('Aurum X Plus');
    expect(row.slug).toBe('aurum-x'); // ausente = preservado
  });

  it('PUT com todos os campos → 200; com um a menos → 400 listando o que falta', async () => {
    const ok = await request(app.getHttpServer())
      .put('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Aurum X',
        slug: 'aurum-x-novo',
        description: null,
        machinesAllowed: 7,
        platforms: ['web', 'windows'],
        deliveryMode: 'HYBRID',
      })
      .expect(200);
    expect(ok.body.machinesAllowed).toBe(7);
    const row = await product();
    expect(row).toMatchObject({
      name: 'Aurum X',
      slug: 'aurum-x-novo',
      machinesAllowed: 7,
      platforms: ['windows', 'web'],
      deliveryMode: 'HYBRID',
    });

    const before = await product();
    const bad = await request(app.getHttpServer())
      .put('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Aurum X', slug: 'aurum-x', machinesAllowed: 7, platforms: ['web'], deliveryMode: 'OFFLINE' })
      .expect(400);
    expect(String(bad.body.message)).toContain('Faltam: description');
    expect(await product()).toMatchObject({ name: before.name, machinesAllowed: before.machinesAllowed });
  });

  it('code/status/preço no corpo → 400 com o motivo, sem tocar o banco', async () => {
    const before = await product();
    const res = await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'OUTRO' })
      .expect(400);
    expect(String(res.body.message)).toContain('código do produto é imutável');
    expect(String(res.body.message)).toContain('crie um produto novo');

    await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'ARCHIVED' })
      .expect(400);
    await request(app.getHttpServer())
      .put('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Aurum X',
        slug: 'aurum-x',
        description: null,
        machinesAllowed: 3,
        platforms: ['web'],
        deliveryMode: 'OFFLINE',
        priceCents: 1,
      })
      .expect(400);
    expect(await product()).toMatchObject({ code: before.code, name: before.name, status: before.status });
  });

  it('campo fora do catálogo → 400; valor inválido → 400; produto inexistente → 404', async () => {
    await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'ok', tags: ['a'] })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ platforms: ['android'] })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ machinesAllowed: 0 })
      .expect(400);

    await request(app.getHttpServer())
      .patch('/v1/products/NAO_EXISTE')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'ok' })
      .expect(404);
  });

  it('409 quando o slug colide (não 500)', async () => {
    const res = await request(app.getHttpServer())
      .patch('/v1/products/AURUM_X')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ slug: 'aurum-pro' })
      .expect(409);
    expect(String(res.body.message)).toContain('já está em uso');
  });
});
