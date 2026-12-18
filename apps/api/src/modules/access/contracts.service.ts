import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ORIGIN_PRIORITY } from './access-policy';
import { CreateContractDto, UpdateContractStatusDto, UpdateItemStatusDto } from './dto';

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

const dateOrNull = (v: string | null | undefined): Date | null => (v ? new Date(v) : null);

// Máquina mínima de estados (Fase 2). Provisionamento de Entitlements a partir
// do contrato acontece na confirmação do pagamento (Fase 4, Billing) — criar
// contrato NÃO autoriza nada por si só (default deny).
const CONTRACT_FLOW: Record<string, string[]> = {
  DRAFT: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['SUSPENDED', 'CANCELLED', 'EXPIRED'],
  SUSPENDED: ['ACTIVE', 'CANCELLED', 'EXPIRED'],
  CANCELLED: [],
  EXPIRED: [],
};

const ITEM_FLOW: Record<string, string[]> = {
  PENDING_PAYMENT: ['ACTIVE', 'CANCELLED', 'EXPIRED'],
  ACTIVE: ['SUSPENDED', 'CANCELLED', 'EXPIRED'],
  SUSPENDED: ['ACTIVE', 'CANCELLED', 'EXPIRED'],
  CANCELLED: [],
  EXPIRED: [],
};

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
export class ContractsService {
  constructor(private readonly prisma: PrismaService) {}

  async createContract(dto: CreateContractDto): Promise<{ id: string; status: string }> {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.accessContract.create({
        data: {
          ownerType: dto.ownerType,
          ownerId: dto.ownerId,
          status: dto.status ?? 'DRAFT',
          startsAt: dateOrNull(dto.startsAt),
          endsAt: dateOrNull(dto.endsAt),
        },
        select: { id: true, status: true },
      });
      for (const item of dto.items) {
        await tx.accessContractItem.create({
          data: {
            contractId: c.id,
            planId: item.planId,
            productId: item.productId,
            unitPriceCents: item.unitPriceCents,
            quantity: item.quantity ?? 1,
            status: 'PENDING_PAYMENT',
            startsAt: dateOrNull(dto.startsAt),
            endsAt: dateOrNull(dto.endsAt),
          },
        });
      }
      return c;
    });
  }

  async listContracts(ownerType?: string, ownerId?: string): Promise<Record<string, unknown>[]> {
    const rows = await this.prisma.accessContract.findMany({
      where: { ...(ownerType ? { ownerType } : {}), ...(ownerId ? { ownerId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        ownerType: true,
        ownerId: true,
        status: true,
        startsAt: true,
        endsAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return rows;
  }

  async getContract(id: string): Promise<Record<string, unknown>> {
    const contract = await this.prisma.accessContract.findUnique({
      where: { id },
      select: {
        id: true,
        ownerType: true,
        ownerId: true,
        status: true,
        startsAt: true,
        endsAt: true,
        createdAt: true,
        updatedAt: true,
        items: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            planId: true,
            productId: true,
            unitPriceCents: true,
            quantity: true,
            status: true,
            startsAt: true,
            endsAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });
    if (!contract) throw new NotFoundException(`contract ${id} não encontrado`);
    return contract;
  }

  async updateContractStatus(id: string, dto: UpdateContractStatusDto): Promise<{ id: string; status: string }> {
    const cur = await this.prisma.accessContract.findUnique({ where: { id }, select: { status: true } });
    if (!cur) throw new NotFoundException(`contract ${id} não encontrado`);
    const from = cur.status;
    if (!(CONTRACT_FLOW[from] ?? []).includes(dto.status)) {
      throw new BadRequestException(`transição contract ${from} → ${dto.status} ilegal`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.accessContract.update({ where: { id }, data: { status: dto.status } });
      await logAdjustment(tx, {
        actor: dto.actor,
        action: `contract.${dto.status.toLowerCase()}`,
        targetType: 'CONTRACT',
        targetId: id,
        reason: dto.reason,
      });
    });
    return { id, status: dto.status };
  }

  async updateItemStatus(
    contractId: string,
    itemId: string,
    dto: UpdateItemStatusDto,
  ): Promise<{ id: string; status: string }> {
    const cur = await this.prisma.accessContractItem.findFirst({
      where: { id: itemId, contractId },
      select: { status: true },
    });
    if (!cur) throw new NotFoundException(`item ${itemId} não encontrado`);
    const from = cur.status;
    if (!(ITEM_FLOW[from] ?? []).includes(dto.status)) {
      throw new BadRequestException(`transição item ${from} → ${dto.status} ilegal`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.accessContractItem.update({ where: { id: itemId }, data: { status: dto.status } });
      await logAdjustment(tx, {
        actor: dto.actor,
        action: `contract_item.${dto.status.toLowerCase()}`,
        targetType: 'CONTRACT',
        targetId: contractId,
        reason: dto.reason,
      });
    });
    return { id: itemId, status: dto.status };
  }

  async listEntitlements(filter: {
    ownerType?: string;
    ownerId?: string;
    productId?: string;
    featureCode?: string;
    status?: string;
  }): Promise<Record<string, unknown>[]> {
    const rows = await this.prisma.accessEntitlement.findMany({
      where: {
        ...(filter.ownerType ? { ownerType: filter.ownerType } : {}),
        ...(filter.ownerId ? { ownerId: filter.ownerId } : {}),
        ...(filter.productId ? { productId: filter.productId } : {}),
        ...(filter.featureCode ? { featureCode: filter.featureCode } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { priority: 'desc' },
      take: 200,
      select: {
        id: true,
        ownerType: true,
        ownerId: true,
        productId: true,
        featureCode: true,
        origin: true,
        originId: true,
        priority: true,
        status: true,
        quotaValue: true,
        startsAt: true,
        expiresAt: true,
        graceUntil: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return rows;
  }

  async upsertEntitlement(dto: {
    ownerType: string;
    ownerId: string;
    productId: string;
    featureCode: string;
    origin: string;
    originId: string;
    priority?: number;
    status?: string;
    quotaValue?: string;
    startsAt?: string;
    expiresAt?: string;
    graceUntil?: string;
  }): Promise<Record<string, unknown>> {
    const priority = dto.priority ?? ORIGIN_PRIORITY[dto.origin] ?? 10;
    try {
      return await this.prisma.accessEntitlement.upsert({
        where: {
          ownerType_ownerId_productId_featureCode_origin_originId: {
            ownerType: dto.ownerType,
            ownerId: dto.ownerId,
            productId: dto.productId,
            featureCode: dto.featureCode,
            origin: dto.origin,
            originId: dto.originId,
          },
        },
        create: {
          ownerType: dto.ownerType,
          ownerId: dto.ownerId,
          productId: dto.productId,
          featureCode: dto.featureCode,
          origin: dto.origin,
          originId: dto.originId,
          priority,
          status: dto.status ?? 'ACTIVE',
          quotaValue: dto.quotaValue ?? null,
          startsAt: dateOrNull(dto.startsAt),
          expiresAt: dateOrNull(dto.expiresAt),
          graceUntil: dateOrNull(dto.graceUntil),
        },
        update: {
          priority,
          status: dto.status ?? 'ACTIVE',
          quotaValue: dto.quotaValue ?? null,
          startsAt: dateOrNull(dto.startsAt),
          expiresAt: dateOrNull(dto.expiresAt),
          graceUntil: dateOrNull(dto.graceUntil),
        },
        select: { id: true, status: true, priority: true },
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('entitlement já existe');
      throw e;
    }
  }
}
