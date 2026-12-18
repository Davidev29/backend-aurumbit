import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ORIGIN_PRIORITY } from './access-policy';
import { GrantBonusDto, LogAdjustmentDto, RevokeBonusDto } from './dto';

function addGraceDays(base: Date): Date {
  // PROJECT.md §1: grace_until = expires_at + 3d.
  return new Date(base.getTime() + 3 * 24 * 60 * 60 * 1000);
}

type Tx = Prisma.TransactionClient;

async function logAdjustment(
  tx: Tx,
  a: { actor: string; action: string; targetType?: string | null; targetId?: string | null; reason: string },
): Promise<void> {
  await tx.accessAccessAdjustment.create({
    data: {
      actor: a.actor,
      action: a.action,
      targetType: a.targetType ?? null,
      targetId: a.targetId ?? null,
      reason: a.reason,
    },
  });
}

@Injectable()
export class BonusService {
  constructor(private readonly prisma: PrismaService) {}

  // Cortesia (reason >= 10, validado no DTO). ends_at null = vitalícia.
  // Materializa Entitlement BONUS/priority 5 quando productId+featureCode dados.
  async grantBonus(dto: GrantBonusDto): Promise<{ bonusId: string; entitlementId: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      const bonus = await tx.accessBonusGrant.create({
        data: {
          ownerType: dto.ownerType,
          ownerId: dto.ownerId,
          productId: dto.productId ?? null,
          featureCode: dto.featureCode ?? null,
          reason: dto.reason,
          endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          status: 'ACTIVE',
          grantedBy: dto.grantedBy,
        },
        select: { id: true },
      });
      let entitlementId: string | null = null;
      if (dto.productId && dto.featureCode) {
        const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
        const ent = await tx.accessEntitlement.upsert({
          where: {
            ownerType_ownerId_productId_featureCode_origin_originId: {
              ownerType: dto.ownerType,
              ownerId: dto.ownerId,
              productId: dto.productId,
              featureCode: dto.featureCode,
              origin: 'BONUS',
              originId: bonus.id,
            },
          },
          create: {
            ownerType: dto.ownerType,
            ownerId: dto.ownerId,
            productId: dto.productId,
            featureCode: dto.featureCode,
            origin: 'BONUS',
            originId: bonus.id,
            priority: ORIGIN_PRIORITY.BONUS,
            status: 'ACTIVE',
            startsAt: new Date(),
            expiresAt: endsAt,
            graceUntil: endsAt ? addGraceDays(endsAt) : null,
          },
          update: {
            status: 'ACTIVE',
            expiresAt: endsAt,
            graceUntil: endsAt ? addGraceDays(endsAt) : null,
          },
          select: { id: true },
        });
        entitlementId = ent.id;
      }
      await logAdjustment(tx, {
        actor: dto.grantedBy,
        action: 'bonus.grant',
        targetType: 'BONUS',
        targetId: bonus.id,
        reason: dto.reason,
      });
      return { bonusId: bonus.id, entitlementId };
    });
  }

  async revokeBonus(id: string, dto: RevokeBonusDto): Promise<{ id: string; status: string }> {
    const cur = await this.prisma.accessBonusGrant.findUnique({ where: { id }, select: { id: true } });
    if (!cur) throw new NotFoundException(`bonus ${id} não encontrado`);
    await this.prisma.$transaction(async (tx) => {
      await tx.accessBonusGrant.update({ where: { id }, data: { status: 'REVOKED' } });
      await tx.accessEntitlement.updateMany({
        where: { origin: 'BONUS', originId: id, status: { not: 'REVOKED' } },
        data: { status: 'REVOKED' },
      });
      await logAdjustment(tx, {
        actor: dto.actor,
        action: 'bonus.revoke',
        targetType: 'BONUS',
        targetId: id,
        reason: dto.reason,
      });
    });
    return { id, status: 'REVOKED' };
  }

  async logAdjustment(dto: LogAdjustmentDto): Promise<{ id: string }> {
    const row = await this.prisma.accessAccessAdjustment.create({
      data: {
        actor: dto.actor,
        action: dto.action,
        targetType: dto.targetType ?? null,
        targetId: dto.targetId ?? null,
        reason: dto.reason,
      },
      select: { id: true },
    });
    return row;
  }

  async listAdjustments(targetType?: string, targetId?: string): Promise<Record<string, unknown>[]> {
    return this.prisma.accessAccessAdjustment.findMany({
      where: { ...(targetType ? { targetType } : {}), ...(targetId ? { targetId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        actor: true,
        action: true,
        targetType: true,
        targetId: true,
        reason: true,
        createdAt: true,
      },
    });
  }
}
