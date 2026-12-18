import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../../common/prisma/prisma.service';
import { imageUrlOf, type ProductImageView } from './products.service';

// Galeria em disco (VPS): metadados em `product_images`, bytes em
// PRODUCT_IMAGES_DIR (default <cwd>/data/product-images; NUNCA no repo).
// filename = `uuid+ext` (basename puro — anti path-traversal).

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
};

export type UploadedImageFile = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

export function resolveImagesDir(): string {
  const configured = process.env.PRODUCT_IMAGES_DIR;
  if (configured && configured.trim().length > 0) return path.resolve(configured);
  return path.resolve(process.cwd(), 'data', 'product-images');
}

/** Extensão segura a partir do mime (allowlist image/*); null = rejeitar. */
export function extensionFor(mimetype: string): string | null {
  if (typeof mimetype !== 'string' || !mimetype.toLowerCase().startsWith('image/')) return null;
  return MIME_TO_EXT[mimetype.toLowerCase()] ?? null;
}

/** Valida upload (mime image/* allowlist + tamanho ≤ 5MB). */
export function assertValidImage(file: UploadedImageFile): string {
  if (!file || typeof file !== 'object') throw new BadRequestException('arquivo ausente (campo "file")');
  const ext = extensionFor(file.mimetype);
  if (!ext) throw new BadRequestException('apenas image/* (png/jpeg/gif/webp/svg/bmp/avif/ico)');
  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new BadRequestException('arquivo vazio');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new BadRequestException('imagem excede 5MB');
  }
  if (!file.buffer || file.buffer.length === 0) throw new BadRequestException('arquivo ausente');
  return ext;
}

@Injectable()
export class ProductImagesService {
  constructor(private readonly prisma: PrismaService) {}

  private dir(): string {
    return resolveImagesDir();
  }

  async saveImage(code: string, file: UploadedImageFile): Promise<ProductImageView> {
    const ext = assertValidImage(file);
    const product = await this.prisma.productsProduct.findUnique({ where: { code }, select: { id: true } });
    if (!product) throw new NotFoundException(`product ${code} não encontrado`);
    const filename = `${randomUUID()}${ext}`;
    const dir = this.dir();
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, filename), file.buffer);
    try {
      const r = await this.prisma.productsProductImage.create({
        data: {
          productId: product.id,
          filename,
          originalName: file.originalname.slice(0, 255),
          mime: file.mimetype,
          sizeBytes: file.size,
        },
        select: {
          id: true,
          filename: true,
          originalName: true,
          mime: true,
          sizeBytes: true,
          createdAt: true,
        },
      });
      return {
        id: r.id,
        filename: r.filename,
        originalName: r.originalName,
        mime: r.mime,
        size: r.sizeBytes,
        url: imageUrlOf(r.filename),
        createdAt: r.createdAt,
      };
    } catch (e) {
      await fs.unlink(path.join(dir, filename)).catch(() => undefined);
      throw e;
    }
  }

  async listImages(code: string): Promise<ProductImageView[]> {
    const product = await this.prisma.productsProduct.findUnique({ where: { code }, select: { id: true } });
    if (!product) throw new NotFoundException(`product ${code} não encontrado`);
    const imgs = await this.prisma.productsProductImage.findMany({
      where: { productId: product.id },
      orderBy: { createdAt: 'asc' },
    });
    return imgs.map((r) => ({
      id: r.id,
      filename: r.filename,
      originalName: r.originalName,
      mime: r.mime,
      size: r.sizeBytes,
      url: imageUrlOf(r.filename),
      createdAt: r.createdAt,
    }));
  }

  async removeImage(code: string, id: string): Promise<{ id: string; removed: boolean }> {
    const product = await this.prisma.productsProduct.findUnique({ where: { code }, select: { id: true } });
    if (!product) throw new NotFoundException(`product ${code} não encontrado`);
    const img = await this.prisma.productsProductImage.findFirst({
      where: { id, productId: product.id },
      select: { filename: true },
    });
    if (!img) throw new NotFoundException(`image ${id} não encontrada`);
    await this.prisma.productsProductImage.delete({ where: { id } });
    await fs.unlink(path.join(this.dir(), path.basename(img.filename))).catch(() => undefined);
    return { id, removed: true };
  }

  /** Stream de leitura: 404 se a linha não existe ou o byte sumiu. */
  async openImageStream(
    filename: string,
  ): Promise<{ stream: ReturnType<typeof createReadStream>; mime: string; size: number }> {
    // Anti path-traversal: basename — qualquer `/`, `\` ou `..` colapsa
    // para um nome simples que não existe na pasta (→ 404).
    const safe = path.basename(filename);
    if (!safe || safe !== filename || safe.includes('\0')) {
      throw new NotFoundException('imagem não encontrada');
    }
    const row = await this.prisma.productsProductImage.findUnique({
      where: { filename: safe },
      select: { mime: true, sizeBytes: true },
    });
    if (!row) throw new NotFoundException('imagem não encontrada');
    const abs = path.join(this.dir(), safe);
    try {
      await fs.access(abs);
    } catch {
      throw new NotFoundException('imagem não encontrada');
    }
    return { stream: createReadStream(abs), mime: row.mime, size: row.sizeBytes };
  }
}
