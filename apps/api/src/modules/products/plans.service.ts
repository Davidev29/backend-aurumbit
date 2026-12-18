import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ArchivePlanDto, CreateFeatureDto, CreatePlanDto } from './dto';

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

export type PlanFeatureView = {
  featureCode: string;
  featureName: string;
  kind: string;
  channel: string;
  unit: string | null;
  value: string | null;
};

export type PlanView = {
  id: string;
  productCode: string;
  code: string;
  name: string;
  priceCents: number;
  billingInterval: string;
  validFrom: Date;
  validTo: Date | null;
  status: string;
  supersededBy: string | null;
  features: PlanFeatureView[];
};

const PLAN_INCLUDE = { product: { select: { code: true } } } as const;

type PlanRow = Prisma.ProductsProductPlanGetPayload<{ include: typeof PLAN_INCLUDE }>;

async function loadFeatures(prisma: PrismaService, planId: string): Promise<PlanFeatureView[]> {
  const rows = await prisma.productsPlanFeature.findMany({
    where: { planId },
    include: { feature: true },
  });
  return rows
    .map((r) => ({
      featureCode: r.feature.code,
      featureName: r.feature.name,
      kind: r.feature.kind,
      channel: r.feature.channel ?? 'BOTH',
      unit: r.feature.unit,
      value: r.value,
    }))
    .sort((a, b) => a.featureCode.localeCompare(b.featureCode));
}

async function toPlanView(prisma: PrismaService, row: PlanRow): Promise<PlanView> {
  return {
    id: row.id,
    productCode: row.product.code,
    code: row.code,
    name: row.name,
    priceCents: row.priceCents,
    billingInterval: row.billingInterval,
    validFrom: row.validFrom,
    validTo: row.validTo,
    status: row.status,
    supersededBy: row.supersededBy,
    features: await loadFeatures(prisma, row.id),
  };
}

@Injectable()
export class FeaturesService {
  constructor(private readonly prisma: PrismaService) {}

  async listFeatures(kind?: string): Promise<
    Array<{ code: string; name: string; kind: string; channel: string; unit: string | null }>
  > {
    const rows = await this.prisma.productsFeature.findMany({
      where: kind ? { kind } : undefined,
      orderBy: { code: 'asc' },
      select: { code: true, name: true, kind: true, channel: true, unit: true },
    });
    return rows.map((r) => ({ ...r, channel: r.channel ?? 'BOTH' }));
  }

  async createFeature(dto: CreateFeatureDto): Promise<{ code: string; kind: string }> {
    try {
      return await this.prisma.productsFeature.create({
        data: {
          code: dto.code,
          name: dto.name,
          description: dto.description ?? null,
          kind: dto.kind,
          unit: dto.unit ?? null,
          channel: dto.channel ?? 'BOTH',
        },
        select: { code: true, kind: true },
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('feature code já existe');
      throw e;
    }
  }
}

@Injectable()
export class PlansService {
  constructor(private readonly prisma: PrismaService) {}

  // Catálogo público: por padrão só linhas ACTIVE.
  async listPlans(productCode?: string, status = 'ACTIVE'): Promise<PlanView[]> {
    const rows = await this.prisma.productsProductPlan.findMany({
      where: {
        ...(status !== 'ALL' ? { status } : {}),
        ...(productCode ? { product: { code: productCode } } : {}),
      },
      include: PLAN_INCLUDE,
    });
    rows.sort(
      (a, b) =>
        a.product.code.localeCompare(b.product.code) ||
        a.code.localeCompare(b.code) ||
        b.validFrom.getTime() - a.validFrom.getTime(),
    );
    return Promise.all(rows.map((r) => toPlanView(this.prisma, r)));
  }

  // Linha vigente: a mais recente com validFrom <= now entre as ACTIVE do code.
  async getPlan(code: string, now = new Date()): Promise<PlanView> {
    const row = await this.prisma.productsProductPlan.findFirst({
      where: { code, status: 'ACTIVE', validFrom: { lte: now } },
      orderBy: { validFrom: 'desc' },
      include: PLAN_INCLUDE,
    });
    if (!row) throw new NotFoundException(`plan ${code} vigente não encontrado`);
    return toPlanView(this.prisma, row);
  }

  // Nova linha de catálogo (preço congelado na linha; sem update — imutabilidade).
  async createPlan(dto: CreatePlanDto): Promise<PlanView> {
    const product = await this.prisma.productsProduct.findUnique({
      where: { code: dto.productCode },
      select: { id: true },
    });
    if (!product) throw new NotFoundException(`product ${dto.productCode} não encontrado`);

    const planId = await this.prisma.$transaction(async (tx) => {
      let id: string;
      try {
        const created = await tx.productsProductPlan.create({
          data: {
            productId: product.id,
            code: dto.code,
            name: dto.name,
            priceCents: dto.priceCents,
            billingInterval: dto.billingInterval,
            validFrom: new Date(dto.validFrom),
            validTo: dto.validTo ? new Date(dto.validTo) : null,
            status: 'DRAFT',
          },
          select: { id: true },
        });
        id = created.id;
      } catch (e) {
        if (isUniqueViolation(e)) {
          throw new ConflictException('plan (code + valid_from) já existe — crie nova vigência');
        }
        throw e;
      }
      for (const f of dto.features ?? []) {
        const feat = await tx.productsFeature.findUnique({
          where: { code: f.featureCode },
          select: { id: true },
        });
        if (!feat) throw new BadRequestException(`feature ${f.featureCode} não existe`);
        await tx.productsPlanFeature.create({
          data: { planId: id, featureId: feat.id, value: f.value ?? null },
        });
      }
      return id;
    });

    const row = await this.prisma.productsProductPlan.findUniqueOrThrow({
      where: { id: planId },
      include: PLAN_INCLUDE,
    });
    return toPlanView(this.prisma, row);
  }

  async archivePlan(id: string, dto: ArchivePlanDto): Promise<{ id: string; status: string }> {
    if (dto.supersededBy) {
      const succ = await this.prisma.productsProductPlan.findUnique({
        where: { id: dto.supersededBy },
        select: { id: true },
      });
      if (!succ) throw new NotFoundException('plan sucessor não encontrado');
    }
    const out = await this.prisma.productsProductPlan.updateMany({
      where: { id, status: { not: 'ARCHIVED' } },
      data: { status: 'ARCHIVED', ...(dto.supersededBy ? { supersededBy: dto.supersededBy } : {}) },
    });
    if (out.count === 0) throw new NotFoundException(`plan ${id} não encontrado ou já arquivado`);
    return { id, status: 'ARCHIVED' };
  }

  // Ativa linha DRAFT (fluxo BFF: create → archive anterior → activate nova).
  // Idempotente: ACTIVE → ACTIVE responde a linha sem erro.
  async activatePlan(id: string): Promise<PlanView> {
    const out = await this.prisma.productsProductPlan.updateMany({
      where: { id, status: { not: 'ARCHIVED' } },
      data: { status: 'ACTIVE' },
    });
    if (out.count === 0) {
      const exists = await this.prisma.productsProductPlan.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new NotFoundException(`plan ${id} não encontrado`);
      throw new ConflictException(`plan ${id} arquivado não pode ser reativado`);
    }
    const row = await this.prisma.productsProductPlan.findUniqueOrThrow({
      where: { id },
      include: PLAN_INCLUDE,
    });
    return toPlanView(this.prisma, row);
  }
}
