import { Injectable } from '@nestjs/common';
import type { CustomerStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Funil comercial de clientes — fonte da tela "Clientes" do admin.
 *
 * Portado para Prisma/SQLite: a identidade vive em `AuthUserIdentity` e a
 * projeção em `CustomersCustomerProfile`. A regra de transição continua
 * monotônica (PROSPECT → ACTIVE; estágios comerciais nunca regridem).
 *
 * Diferença conhecida vs. o SQL antigo: `updatedAt` é `@updatedAt` no schema,
 * então uma atualização só de e-mail também o move. O estágio em si continua
 * mudando apenas quando muda de verdade.
 */

/** Estágio do funil, derivado do `CustomerStatus` persistido. */
export type CustomerStage = 'PROSPECT' | 'PENDING_PAYMENT' | 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';

/** Linha da listagem de clientes para o admin. */
export interface AdminCustomerRow {
  /** `CustomerProfile.id` (projeção) — mesmo id usado nos detalhes. */
  id: string;
  /** `AuthUserIdentity.id` (opaco; FK real no schema de domínio). */
  identityId: string;
  /** Nome exibido: vem do perfil; vazio cai para a parte local do e-mail. */
  name: string;
  email: string;
  stage: CustomerStage;
  /** `email_verified_at` preenchido (conta ativada). */
  emailVerified: boolean;
  /** `AuthUserIdentity.createdAt` — quando o cadastro foi enviado. */
  registeredAt: string;
  /** `CustomerProfile.updatedAt` — quando o estágio mudou pela última vez. */
  stageChangedAt: string;
}

export interface AdminCustomerPage {
  data: AdminCustomerRow[];
  meta: { nextCursor: string | null; limit: number };
}

export interface ListAdminCustomersParams {
  /** Busca por nome/e-mail (LIKE; SQLite é case-insensitive em ASCII). */
  q?: string | null;
  stage?: CustomerStage | null;
  /** Cursor opaco = `CustomerProfile.id` do último item da página. */
  cursor?: string | null;
  limit?: number;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const STAGES: CustomerStage[] = ['PROSPECT', 'PENDING_PAYMENT', 'ACTIVE', 'SUSPENDED', 'CANCELLED'];

@Injectable()
export class CustomerPipelineService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Materializa a projeção PF a partir das identidades (idempotente). Chamado
   * no boot do admin e antes de cada listagem: garante que um cadastro feito
   * há 1 segundo já apareça como prospect.
   *
   * Retorna quantas identidades foram processadas (mesmo contrato do
   * `rowCount` do upsert antigo).
   */
  async syncIdentities(): Promise<number> {
    const identities = await this.prisma.authUserIdentity.findMany({
      where: { status: { not: 'DELETED' } },
      select: { id: true, email_display: true, email_verified_at: true, status: true, createdAt: true },
    });

    await this.prisma.$transaction(async (tx) => {
      for (const u of identities) {
        const desired: CustomerStatus = u.email_verified_at !== null || u.status === 'ACTIVE' ? 'ACTIVE' : 'PROSPECT';
        const existing = await tx.customersCustomerProfile.findUnique({ where: { identityId: u.id } });

        if (!existing) {
          await tx.customersCustomerProfile.upsert({
            where: { identityId: u.id },
            create: {
              kind: 'PF',
              identityId: u.id,
              status: desired,
              name: '',
              email: u.email_display,
              createdAt: u.createdAt,
            },
            // corrida com outro sync: não rebaixa nem sobrescreve estágio
            update: {},
          });
          continue;
        }

        const promote = existing.status === 'PROSPECT' && desired === 'ACTIVE';
        const emailChanged = existing.email !== u.email_display;
        if (promote) {
          await tx.customersCustomerProfile.update({
            where: { id: existing.id },
            data: { status: 'ACTIVE', email: u.email_display },
          });
        } else if (emailChanged) {
          await tx.customersCustomerProfile.update({
            where: { id: existing.id },
            data: { email: u.email_display },
          });
        }
      }
    });

    return identities.length;
  }

  /** Listagem do funil (admin). Roda o sync antes de ler. */
  async list(params: ListAdminCustomersParams = {}): Promise<AdminCustomerPage> {
    await this.syncIdentities();

    const limit = Math.min(Math.max(params.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const q = params.q?.trim() ? params.q.trim() : null;
    const stage = params.stage ?? null;
    const cursor = params.cursor ?? null;

    let before: Date | null = null;
    if (cursor) {
      const anchor = await this.prisma.customersCustomerProfile.findUnique({
        where: { id: cursor },
        select: { createdAt: true },
      });
      // Cursor desconhecido → ignora (começa do início; documentado).
      before = anchor?.createdAt ?? null;
    }

    const where: Prisma.CustomersCustomerProfileWhereInput = {
      kind: 'PF',
      ...(stage ? { status: stage } : {}),
      ...(q ? { OR: [{ email: { contains: q } }, { name: { contains: q } }] } : {}),
      ...(before ? { createdAt: { lt: before } } : {}),
    };

    const rows = await this.prisma.customersCustomerProfile.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    const identityIds = page.map((r) => r.identityId).filter((v): v is string => v !== null);
    const identities = await this.prisma.authUserIdentity.findMany({
      where: { id: { in: identityIds } },
      select: { id: true, email_verified_at: true, createdAt: true },
    });
    const identityById = new Map(identities.map((i) => [i.id, i]));

    const data = page
      .filter((r) => r.identityId !== null && identityById.has(r.identityId))
      .map((r) => {
        const identity = identityById.get(r.identityId!)!;
        const email = r.email ?? '';
        const name = r.name && r.name.trim() !== '' ? r.name : (email.split('@')[0] ?? '');
        return {
          id: r.id,
          identityId: r.identityId!,
          name,
          email,
          stage: r.status as CustomerStage,
          emailVerified: identity.email_verified_at !== null,
          registeredAt: (identity.createdAt ?? r.createdAt).toISOString(),
          stageChangedAt: r.updatedAt.toISOString(),
        } satisfies AdminCustomerRow;
      });

    return {
      data,
      meta: { nextCursor: hasMore ? (data[data.length - 1]?.id ?? null) : null, limit },
    };
  }

  /** Contagem por estágio (cards do topo do admin). */
  async countByStage(): Promise<Record<CustomerStage, number>> {
    const grouped = await this.prisma.customersCustomerProfile.groupBy({
      by: ['status'],
      where: { kind: 'PF' },
      _count: { _all: true },
    });
    const out: Record<CustomerStage, number> = {
      PROSPECT: 0,
      PENDING_PAYMENT: 0,
      ACTIVE: 0,
      SUSPENDED: 0,
      CANCELLED: 0,
    };
    for (const g of grouped) {
      if (STAGES.includes(g.status as CustomerStage)) out[g.status as CustomerStage] = g._count._all;
    }
    return out;
  }
}
