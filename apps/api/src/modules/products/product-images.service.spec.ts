import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { NotFoundException } from '@nestjs/common';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import {
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  ProductImagesService,
  assertValidImage,
  assertValidMedia,
  extensionFor,
  maxBytesFor,
  mediaKindFor,
} from './product-images.service';

jest.setTimeout(30_000);

describe('extensionFor/assertValidImage (upload: image/* até 5MB)', () => {
  it('aceita mimes da allowlist com a extensão correta', () => {
    expect(extensionFor('image/png')).toBe('.png');
    expect(extensionFor('image/jpeg')).toBe('.jpg');
    expect(extensionFor('image/webp')).toBe('.webp');
    expect(extensionFor('IMAGE/PNG')).toBe('.png');
  });

  it('rejeita não-imagem e image/* fora da allowlist', () => {
    expect(extensionFor('text/plain')).toBeNull();
    expect(extensionFor('application/pdf')).toBeNull();
    expect(extensionFor('image/tiff')).toBeNull();
    expect(extensionFor('')).toBeNull();
    expect(
      assertValidImage.bind(null, {
        originalname: 'a.pdf',
        mimetype: 'application/pdf',
        size: 10,
        buffer: Buffer.from([1]),
      }),
    ).toThrow(/apenas image/);
  });

  it('rejeita vazio e acima de 5MB', () => {
    const png = { originalname: 'a.png', mimetype: 'image/png' } as const;
    expect(() =>
      assertValidImage({ ...png, size: 0, buffer: Buffer.alloc(0) }),
    ).toThrow(/vazio|ausente/);
    expect(() =>
      assertValidImage({ ...png, size: MAX_IMAGE_BYTES + 1, buffer: Buffer.alloc(1) }),
    ).toThrow(/5MB/);
    expect(
      assertValidImage({ ...png, size: 4, buffer: Buffer.from([137, 80, 78, 71]) }),
    ).toBe('.png');
  });
});

describe('mídia: vídeo (allowlist + teto próprio)', () => {
  it('aceita vídeos da allowlist com extensão e teto de 50MB', () => {
    expect(extensionFor('video/mp4')).toBe('.mp4');
    expect(extensionFor('video/webm')).toBe('.webm');
    expect(extensionFor('VIDEO/MP4')).toBe('.mp4');
    expect(mediaKindFor('video/mp4')).toBe('video');
    expect(mediaKindFor('image/png')).toBe('image');
    expect(maxBytesFor('video/mp4')).toBe(MAX_VIDEO_BYTES);
    expect(maxBytesFor('image/png')).toBe(MAX_IMAGE_BYTES);
  });

  it('vídeo acima de 5MB passa, acima de 50MB não', () => {
    const mp4 = { originalname: 'demo.mp4', mimetype: 'video/mp4', buffer: Buffer.from([1]) };
    expect(() => assertValidMedia({ ...mp4, size: MAX_IMAGE_BYTES + 1 })).not.toThrow();
    expect(() => assertValidMedia({ ...mp4, size: MAX_VIDEO_BYTES + 1 })).toThrow(/50MB/);
    expect(assertValidMedia({ ...mp4, size: 8 })).toEqual({
      ext: '.mp4',
      kind: 'video',
      maxBytes: MAX_VIDEO_BYTES,
    });
  });

  it('assertValidImage continua estrito (rejeita vídeo)', () => {
    expect(() =>
      assertValidImage({ originalname: 'v.mp4', mimetype: 'video/mp4', size: 8, buffer: Buffer.from([1]) }),
    ).toThrow(/apenas image/);
  });
});

describe('ProductImagesService (SQLite real + disco)', () => {
  let db: TestDb;
  let svc: ProductImagesService;
  let dir: string;
  const prevDir = process.env.PRODUCT_IMAGES_DIR;

  beforeAll(async () => {
    db = await createTestDb();
    svc = new ProductImagesService(db.prisma);
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prodimg-'));
    process.env.PRODUCT_IMAGES_DIR = dir;
    await db.prisma.productsProductImage.deleteMany();
    await db.prisma.productsProduct.deleteMany();
    await db.prisma.productsProduct.create({
      data: { code: 'AURUM_X', name: 'Aurum X', slug: 'aurum-x' },
    });
  });

  afterEach(async () => {
    if (prevDir === undefined) delete process.env.PRODUCT_IMAGES_DIR;
    else process.env.PRODUCT_IMAGES_DIR = prevDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const pngFile = () => ({
    originalname: 'foto.png',
    mimetype: 'image/png',
    size: 4,
    buffer: Buffer.from([137, 80, 78, 71]),
  });

  it('save → arquivo `uuid+ext` no disco + linha; list monta url', async () => {
    const saved = await svc.saveImage('AURUM_X', pngFile());
    expect(saved.url).toBe(`/v1/product-images/${saved.filename}`);

    const onDisk = await fs.readdir(dir);
    expect(onDisk).toHaveLength(1);
    expect(onDisk[0]).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(await fs.readFile(path.join(dir, onDisk[0]))).toEqual(pngFile().buffer);

    const list = await svc.listImages('AURUM_X');
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(saved.id);
    expect(list[0].size).toBe(4);
  });

  it('save de produto inexistente → 404 sem tocar no disco', async () => {
    await expect(svc.saveImage('NOPE', pngFile())).rejects.toBeInstanceOf(NotFoundException);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('save apaga o byte se o INSERT falhar', async () => {
    const spy = jest
      .spyOn(db.prisma.productsProductImage, 'create')
      .mockRejectedValueOnce(new Error('db down'));
    await expect(svc.saveImage('AURUM_X', pngFile())).rejects.toThrow('db down');
    expect(await fs.readdir(dir)).toEqual([]);
    spy.mockRestore();
  });

  it('remove: 404 se inexistente; existente apaga linha + arquivo', async () => {
    await expect(svc.removeImage('NOPE', 'img-x')).rejects.toBeInstanceOf(NotFoundException);

    const saved = await svc.saveImage('AURUM_X', pngFile());
    await expect(svc.removeImage('AURUM_X', saved.id)).resolves.toEqual({
      id: saved.id,
      removed: true,
    });
    expect(await fs.readdir(dir)).toEqual([]);
    expect(await db.prisma.productsProductImage.count()).toBe(0);
  });

  it('traversal: `../` e subpaths dão 404 sem tocar no banco', async () => {
    const spy = jest.spyOn(db.prisma.productsProductImage, 'findUnique');
    await expect(svc.openImageStream('../secret.png')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.openImageStream('sub/dir.png')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.openImageStream('')).rejects.toBeInstanceOf(NotFoundException);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('stream: 404 se a linha não existe; 404 se o byte sumiu do disco', async () => {
    await expect(svc.openImageStream('ghost.png')).rejects.toBeInstanceOf(NotFoundException);

    await db.prisma.productsProductImage.create({
      data: {
        productId: (await db.prisma.productsProduct.findUnique({ where: { code: 'AURUM_X' } }))!.id,
        filename: 'orphan.png',
        originalName: 'orphan.png',
        mime: 'image/png',
        sizeBytes: 4,
      },
    });
    await expect(svc.openImageStream('orphan.png')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('stream: devolve mime/size e lê os bytes do disco', async () => {
    const saved = await svc.saveImage('AURUM_X', pngFile());
    const out = await svc.openImageStream(saved.filename);
    expect(out.mime).toBe('image/png');
    expect(out.size).toBe(4);
    const chunks: Buffer[] = [];
    for await (const chunk of out.stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks)).toEqual(pngFile().buffer);
  });
});
