import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { generateLicenseKey } from './license-keys';

export type PromotionType = 'BONUS' | 'DISCOUNT';

export interface CreatePromotionInput {
  productId: string;
  type: PromotionType;
  discountPercent?: number;
  expiresInHours?: number | null;
  maxDevices?: number;
  note?: string | null;
  influencerName?: string | null;
  influencerPlatformUrl?: string | null;
  influencerSource?: string | null;
  commissionPercent?: number;
}

@Injectable()
export class PromotionsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: CreatePromotionInput) {
    const type = input.type === 'DISCOUNT' ? 'DISCOUNT' : 'BONUS';
    const discountPercent = type === 'DISCOUNT' ? Math.max(0, Math.min(100, input.discountPercent ?? 0)) : 0;
    const commissionPercent = type === 'DISCOUNT' ? Math.max(0, Math.min(100, input.commissionPercent ?? 0)) : 0;
    const maxDevices = input.maxDevices ?? (type === 'BONUS' ? 1 : 3);
    const expiresInHours = input.expiresInHours ?? null;
    // partial key: generate full key then mask last 4 digits.
    const fullKey = generateLicenseKey();
    const partial = fullKey.slice(0, fullKey.length - 4) + '****';
    const basePrefix = fullKey.slice(0, fullKey.length - 4);
    const baseHash = createHash('sha256').update(fullKey).digest('hex');
    return this.prisma.licensingPromotion.create({
      data: {
        id: randomUUID(),
        productId: input.productId,
        type,
        promoCode: partial,
        discountPercent,
        expiresInHours,
        maxDevices,
        note: input.note ?? null,
        influencerName: input.influencerName ?? null,
        influencerPlatformUrl: input.influencerPlatformUrl ?? null,
        influencerSource: input.influencerSource ?? null,
        commissionPercent,
        keyBasePrefix: basePrefix,
        keyBaseHash: baseHash,
        status: 'ACTIVE',
      },
    });
  }

  async listByProduct(productId: string) {
    return this.prisma.licensingPromotion.findMany({
      where: { productId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async validateCode(promoCode: string) {
    const promo = await this.prisma.licensingPromotion.findFirst({
      where: { promoCode, status: 'ACTIVE' },
    });
    if (!promo) throw new NotFoundException('código promocional inválido ou inativo.');
    if (promo.expiresInHours && promo.createdAt) {
      const created = new Date(promo.createdAt).getTime();
      if (Date.now() > created + promo.expiresInHours * 3600_000) {
        throw new NotFoundException('código promocional expirado.');
      }
    }
    return promo;
  }

  async get(id: string) {
    const promo = await this.prisma.licensingPromotion.findUnique({ where: { id } });
    if (!promo) throw new NotFoundException('promoção não encontrada.');
    return promo;
  }
}
