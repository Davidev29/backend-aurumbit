import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  CreatePayableDto,
  CreateReceivableDto,
  MarkPaidDto,
  MarkReceivedDto,
} from './finance.dto';
import { FinanceAggregate, IllegalTransitionError, assertTransition } from './finance-transitions';

// Fase 9 (ADR-006 §6): categorias/contas sao append-only — só create/list/get
// (sem endpoint de DELETE). Desativacao é soft via active=false; hard DELETE
// é bloqueado pelas FKs RESTRICT do schema.
function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

// Baixas manuais exigem `Idempotency-Key` (mín. 8 chars — mesmo padrão de
// `finance-automation.service.ts`/`FinanceAutomationController.keyOf`).
// Antes, `idempotencyKey ?? randomUUID()` gerava chave nova a cada request
// sem o header: a dedupe por `UNIQUE(financial_transactions.idempotencyKey)`
// nunca protegia e o retry virava 2ª Transaction + saldo creditado 2×.
function requireIdempotencyKey(key?: string): string {
  const k = (key ?? '').trim();
  if (k.length < 8) {
    throw new BadRequestException({
      code: 'IDEMPOTENCY_REQUIRED',
      message: 'Idempotency-Key obrigatória (mín. 8 chars).',
    });
  }
  return k;
}

const CATEGORY_SELECT = {
  id: true,
  orgId: true,
  code: true,
  name: true,
  type: true,
  active: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FinanceFinancialCategorySelect;

const ACCOUNT_SELECT = {
  id: true,
  orgId: true,
  code: true,
  name: true,
  type: true,
  balanceCents: true,
  active: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FinanceFinancialAccountSelect;

const RECEIVABLE_SELECT = {
  id: true,
  orgId: true,
  sourceType: true,
  sourceId: true,
  categoryId: true,
  amountCents: true,
  dueDate: true,
  status: true,
  receivedAt: true,
  accountId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FinanceReceivableSelect;

const PAYABLE_SELECT = {
  id: true,
  orgId: true,
  sourceType: true,
  sourceId: true,
  categoryId: true,
  amountCents: true,
  dueDate: true,
  status: true,
  paidAt: true,
  accountId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FinancePayableSelect;

const TRANSACTION_SELECT = {
  id: true,
  orgId: true,
  accountId: true,
  categoryId: true,
  kind: true,
  amountCents: true,
  occurredAt: true,
  receivableId: true,
  payableId: true,
  provider: true,
  externalId: true,
  idempotencyKey: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FinanceFinancialTransactionSelect;

// Fase 5 — Finance core sobre Prisma/SQLite (schema único); sem acesso a
// outros domínios. Toda query é escopada por orgId (WHERE orgId).
// REGRA DE OURO: `financial_accounts.balanceCents` SÓ é mutado em
// `markReceived`/`markPaid`, via FinancialTransaction na mesma txn —
// nenhum outro método contém UPDATE em balanceCents.
// Baixas são idempotentes: replay do mesmo idempotencyKey (ou de um título
// já baixado) retorna o existente sem duplicar nem reemitir outbox.
// Projections compute: OUTRO workstream — aqui só persistência/consulta
// do realizado; nenhum cálculo de projeção neste service.
@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ilegal → 422 + alerta `finance.transition_rejected`, SEM sobrescrever
   * a linha (PROJECT.md §5).
   */
  private reject(
    aggregate: FinanceAggregate,
    from: string,
    to: string,
    err: IllegalTransitionError,
    extra: Record<string, unknown> = {},
  ): never {
    this.logger.warn(
      JSON.stringify({
        event: 'finance.transition_rejected',
        aggregate,
        from,
        to,
        allowed: err.allowed,
        ...extra,
        at: new Date().toISOString(),
      }),
    );
    throw new UnprocessableEntityException(`transição ilegal em ${aggregate}: ${from} → ${to}`);
  }

  private check(aggregate: FinanceAggregate, from: string, to: string, extra: Record<string, unknown> = {}): void {
    try {
      assertTransition(aggregate, from, to);
    } catch (e) {
      if (e instanceof IllegalTransitionError) this.reject(aggregate, from, to, e, extra);
      throw e;
    }
  }

  // -- Categories (CRUD de leitura + criação idempotente por (org, code)) --

  async createCategory(orgId: string, dto: { code: string; name?: string; type: string }) {
    try {
      return await this.prisma.financeFinancialCategory.create({
        data: { id: randomUUID(), orgId, code: dto.code, name: dto.name ?? null, type: dto.type },
        select: CATEGORY_SELECT,
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
    return this.prisma.financeFinancialCategory.findUnique({
      where: { orgId_code: { orgId, code: dto.code } },
      select: CATEGORY_SELECT,
    });
  }

  async listCategories(orgId: string, activeOnly = false) {
    return this.prisma.financeFinancialCategory.findMany({
      where: { orgId, ...(activeOnly ? { active: true } : {}) },
      orderBy: { code: 'asc' },
      select: CATEGORY_SELECT,
    });
  }

  async getCategory(orgId: string, id: string) {
    const row = await this.prisma.financeFinancialCategory.findFirst({
      where: { id, orgId },
      select: CATEGORY_SELECT,
    });
    if (!row) throw new NotFoundException(`categoria ${id} não encontrada`);
    return row;
  }

  // -- Accounts (CRUD de leitura + criação idempotente por (org, code)) ----

  async createAccount(orgId: string, dto: { code: string; name?: string; type: string }) {
    try {
      return await this.prisma.financeFinancialAccount.create({
        data: { id: randomUUID(), orgId, code: dto.code, name: dto.name ?? null, type: dto.type },
        select: ACCOUNT_SELECT,
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
    return this.prisma.financeFinancialAccount.findUnique({
      where: { orgId_code: { orgId, code: dto.code } },
      select: ACCOUNT_SELECT,
    });
  }

  async listAccounts(orgId: string, activeOnly = false) {
    return this.prisma.financeFinancialAccount.findMany({
      where: { orgId, ...(activeOnly ? { active: true } : {}) },
      orderBy: { code: 'asc' },
      select: ACCOUNT_SELECT,
    });
  }

  async getAccount(orgId: string, id: string) {
    const row = await this.prisma.financeFinancialAccount.findFirst({
      where: { id, orgId },
      select: ACCOUNT_SELECT,
    });
    if (!row) throw new NotFoundException(`conta ${id} não encontrada`);
    return row;
  }

  // -- Receivables ---------------------------------------------------------

  async createReceivable(orgId: string, dto: CreateReceivableDto) {
    if (dto.sourceType === 'INVOICE' && !dto.sourceId) {
      throw new BadRequestException('recebível INVOICE exige source_id (billing.Invoice.id)');
    }
    // Condicional "quando INVOICE" do UNIQUE(sourceType, sourceId):
    // MANUAL sem sourceId recebe `manual:<uuid>` (nunca colide).
    const sourceId = dto.sourceId ?? (dto.sourceType === 'MANUAL' ? `manual:${randomUUID()}` : null);
    if (sourceId) {
      const existing = await this.prisma.financeReceivable.findFirst({
        where: { sourceType: dto.sourceType, sourceId, orgId },
        select: RECEIVABLE_SELECT,
      });
      if (existing) return existing; // replay: mesma origem → mesmo título
    }
    if (dto.categoryId) await this.requireCategory(orgId, dto.categoryId, 'INCOME');
    return this.prisma.financeReceivable.create({
      data: {
        id: randomUUID(),
        orgId,
        sourceType: dto.sourceType,
        sourceId,
        categoryId: dto.categoryId ?? null,
        amountCents: dto.amountCents,
        dueDate: new Date(dto.dueDate),
        status: dto.status ?? 'PREVISTO',
      },
      select: RECEIVABLE_SELECT,
    });
  }

  async listReceivables(orgId: string, filters: { status?: string; from?: string; to?: string; limit?: number }) {
    const where: Prisma.FinanceReceivableWhereInput = { orgId };
    if (filters.status) where.status = filters.status;
    if (filters.from || filters.to) {
      where.dueDate = {
        ...(filters.from ? { gte: new Date(filters.from) } : {}),
        ...(filters.to ? { lte: new Date(filters.to) } : {}),
      };
    }
    return this.prisma.financeReceivable.findMany({
      where,
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      take: filters.limit ? Math.min(filters.limit, 500) : undefined,
      select: RECEIVABLE_SELECT,
    });
  }

  async getReceivable(orgId: string, id: string) {
    const row = await this.prisma.financeReceivable.findFirst({
      where: { id, orgId },
      select: RECEIVABLE_SELECT,
    });
    if (!row) throw new NotFoundException(`recebível ${id} não encontrado`);
    return row;
  }

  /**
   * Baixa de recebimento (idempotente). `Idempotency-Key` é OBRIGATÓRIA
   * (mín. 8 chars) — sem ela cada retry gerava chave nova e não deduplicava.
   * Replay do mesmo idempotencyKey — ou de um título já RECEBIDO — retorna
   * `{ receivable, transaction }` existentes, sem duplicar Transaction, sem
   * remexer saldo, sem reemitir outbox. Sucesso: RECEBIDO + Transaction
   * INCOME + saldo += valor + outbox, tudo na mesma txn.
   *
   * Guarda de concorrência: o `check()` roda FORA da txn, então duas
   * requests com chaves DIFERENTES podem passar nele juntas. O
   * `AND status <> 'RECEBIDO'` no WHERE é o backstop atômico — o perdedor
   * da race casa 0 linhas e devolve o estado vencedor (replay), nunca 500 e
   * nunca 2 Transaction para o mesmo título.
   */
  async markReceived(orgId: string, id: string, dto: MarkReceivedDto, idempotencyKey: string) {
    const key = requireIdempotencyKey(idempotencyKey);
    // Replay pela chave: mesma baixa, sem duplicar.
    const replay = await this.findTransactionByKey(orgId, key);
    if (replay) {
      const receivable = await this.getReceivable(orgId, id);
      return { receivable, transaction: replay };
    }
    const current = await this.getReceivable(orgId, id);
    if (current.status === 'RECEBIDO') {
      const transaction = await this.findTransactionByReceivable(orgId, id);
      return { receivable: current, transaction };
    }
    this.check('receivable', current.status, 'RECEBIDO', { receivableId: id });
    const account = await this.getAccount(orgId, dto.accountId);
    if (!account.active) {
      throw new UnprocessableEntityException('baixa exige conta ativa');
    }
    if (current.categoryId) await this.requireCategory(orgId, current.categoryId, 'INCOME');
    const categoryId = current.categoryId ?? (await this.defaultCategory(orgId, 'INCOME')).id;
    const provider = dto.provider ?? 'MANUAL';
    const externalId = dto.externalId ?? `manual:${randomUUID()}`;
    const occurredAt = dto.receivedAt ?? new Date().toISOString();
    try {
      const out = await this.prisma.$transaction(async (tx) => {
        // Guarda de status no WHERE (backstop atômico da corrida): o título
        // só é baixado se ainda não estiver RECEBIDO no momento da escrita.
        const rec = await tx.financeReceivable.updateMany({
          where: { id, orgId, status: { not: 'RECEBIDO' } },
          data: { status: 'RECEBIDO', receivedAt: new Date(occurredAt), accountId: dto.accountId },
        });
        if (rec.count === 0) {
          // Perdedor da race (outra baixa já RECEBIDO): desfaz e devolve o
          // estado vencedor — replay idempotente, sem 2ª Transaction.
          return { raced: true as const };
        }
        const transaction = await tx.financeFinancialTransaction.create({
          data: {
            id: randomUUID(),
            orgId,
            accountId: dto.accountId,
            categoryId,
            kind: 'INCOME',
            amountCents: current.amountCents,
            occurredAt: new Date(occurredAt),
            receivableId: id,
            provider,
            externalId,
            idempotencyKey: key,
          },
          select: TRANSACTION_SELECT,
        });
        // ÚNICO ponto de mutação de saldo no domínio (REGRA DE OURO).
        await tx.financeFinancialAccount.updateMany({
          where: { id: dto.accountId, orgId },
          data: { balanceCents: { increment: current.amountCents } },
        });
        await this.insertOutbox(tx, orgId, 'Receivable', id, 'finance.receivable.received.v1', {
          receivableId: id,
          transactionId: transaction.id,
          accountId: dto.accountId,
          amountCents: current.amountCents,
          receivedAt: occurredAt,
        });
        const receivable = await tx.financeReceivable.findFirst({
          where: { id, orgId },
          select: RECEIVABLE_SELECT,
        });
        if (!receivable) throw new Error(`recebível ${id} sumiu na transação`);
        return { receivable, transaction };
      });
      if ('raced' in out) {
        const receivable = await this.getReceivable(orgId, id);
        const transaction = await this.findTransactionByReceivable(orgId, id);
        return { receivable, transaction };
      }
      return out;
    } catch (e) {
      if (isUniqueViolation(e)) {
        // Conflito de idempotencyKey (replay da mesma baixa) → devolve o
        // existente. Conflito de provider/externalId → 409 (contrato antigo).
        const existing = await this.findTransactionByKey(orgId, key);
        if (existing) {
          const receivable = await this.getReceivable(orgId, id);
          return { receivable, transaction: existing };
        }
        throw new ConflictException('transação já registrada (provider/externalId em uso)');
      }
      throw e;
    }
  }

  // -- Payables ------------------------------------------------------------

  async createPayable(orgId: string, dto: CreatePayableDto) {
    if ((dto.sourceType === 'REFUND' || dto.sourceType === 'SUPPLIER') && !dto.sourceId) {
      throw new BadRequestException(`pagável ${dto.sourceType} exige source_id`);
    }
    const sourceId = dto.sourceId ?? `manual:${randomUUID()}`;
    const dup = await this.prisma.financePayable.findFirst({
      where: { sourceType: dto.sourceType, sourceId, orgId },
      select: PAYABLE_SELECT,
    });
    if (dup) return dup; // replay
    if (dto.categoryId) await this.requireCategory(orgId, dto.categoryId, 'EXPENSE');
    return this.prisma.financePayable.create({
      data: {
        id: randomUUID(),
        orgId,
        sourceType: dto.sourceType,
        sourceId,
        categoryId: dto.categoryId ?? null,
        amountCents: dto.amountCents,
        dueDate: new Date(dto.dueDate),
        status: dto.status ?? 'PREVISTO',
      },
      select: PAYABLE_SELECT,
    });
  }

  async listPayables(orgId: string, filters: { status?: string; from?: string; to?: string; limit?: number }) {
    const where: Prisma.FinancePayableWhereInput = { orgId };
    if (filters.status) where.status = filters.status;
    if (filters.from || filters.to) {
      where.dueDate = {
        ...(filters.from ? { gte: new Date(filters.from) } : {}),
        ...(filters.to ? { lte: new Date(filters.to) } : {}),
      };
    }
    return this.prisma.financePayable.findMany({
      where,
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      take: filters.limit ? Math.min(filters.limit, 500) : undefined,
      select: PAYABLE_SELECT,
    });
  }

  async getPayable(orgId: string, id: string) {
    const row = await this.prisma.financePayable.findFirst({
      where: { id, orgId },
      select: PAYABLE_SELECT,
    });
    if (!row) throw new NotFoundException(`pagável ${id} não encontrado`);
    return row;
  }

  /**
   * Baixa de pagamento (idempotente, espelho de markReceived).
   * `Idempotency-Key` obrigatória (mín. 8 chars) + guarda de concorrência
   * `AND status <> 'PAGO'` no WHERE — mesmo backstop atômico de
   * `markReceived`: o perdedor da race casa 0 linhas e devolve o estado
   * vencedor. Sucesso: PAGO + Transaction EXPENSE + saldo -= valor + outbox,
   * mesma txn.
   */
  async markPaid(orgId: string, id: string, dto: MarkPaidDto, idempotencyKey: string) {
    const key = requireIdempotencyKey(idempotencyKey);
    const replay = await this.findTransactionByKey(orgId, key);
    if (replay) {
      const payable = await this.getPayable(orgId, id);
      return { payable, transaction: replay };
    }
    const current = await this.getPayable(orgId, id);
    if (current.status === 'PAGO') {
      const transaction = await this.findTransactionByPayable(orgId, id);
      return { payable: current, transaction };
    }
    this.check('payable', current.status, 'PAGO', { payableId: id });
    const account = await this.getAccount(orgId, dto.accountId);
    if (!account.active) {
      throw new UnprocessableEntityException('baixa exige conta ativa');
    }
    if (current.categoryId) await this.requireCategory(orgId, current.categoryId, 'EXPENSE');
    const categoryId = current.categoryId ?? (await this.defaultCategory(orgId, 'EXPENSE')).id;
    const provider = dto.provider ?? 'MANUAL';
    const externalId = dto.externalId ?? `manual:${randomUUID()}`;
    const occurredAt = dto.paidAt ?? new Date().toISOString();
    try {
      const out = await this.prisma.$transaction(async (tx) => {
        // Guarda de status no WHERE (backstop atômico da corrida).
        const pay = await tx.financePayable.updateMany({
          where: { id, orgId, status: { not: 'PAGO' } },
          data: { status: 'PAGO', paidAt: new Date(occurredAt), accountId: dto.accountId },
        });
        if (pay.count === 0) {
          // Perdedor da race: devolve o estado vencedor, sem 2ª Transaction
          // e sem tocar o saldo.
          return { raced: true as const };
        }
        const transaction = await tx.financeFinancialTransaction.create({
          data: {
            id: randomUUID(),
            orgId,
            accountId: dto.accountId,
            categoryId,
            kind: 'EXPENSE',
            amountCents: current.amountCents,
            occurredAt: new Date(occurredAt),
            payableId: id,
            provider,
            externalId,
            idempotencyKey: key,
          },
          select: TRANSACTION_SELECT,
        });
        // ÚNICO ponto de mutação de saldo no domínio (REGRA DE OURO).
        await tx.financeFinancialAccount.updateMany({
          where: { id: dto.accountId, orgId },
          data: { balanceCents: { decrement: current.amountCents } },
        });
        await this.insertOutbox(tx, orgId, 'Payable', id, 'finance.payable.paid.v1', {
          payableId: id,
          transactionId: transaction.id,
          accountId: dto.accountId,
          amountCents: current.amountCents,
          paidAt: occurredAt,
        });
        const payable = await tx.financePayable.findFirst({
          where: { id, orgId },
          select: PAYABLE_SELECT,
        });
        if (!payable) throw new Error(`pagável ${id} sumiu na transação`);
        return { payable, transaction };
      });
      if ('raced' in out) {
        const payable = await this.getPayable(orgId, id);
        const transaction = await this.findTransactionByPayable(orgId, id);
        return { payable, transaction };
      }
      return out;
    } catch (e) {
      if (isUniqueViolation(e)) {
        const existing = await this.findTransactionByKey(orgId, key);
        if (existing) {
          const payable = await this.getPayable(orgId, id);
          return { payable, transaction: existing };
        }
        throw new ConflictException('transação já registrada (provider/externalId em uso)');
      }
      throw e;
    }
  }

  // -- Transactions (extrato realizado) --------------------------------------

  async listTransactions(
    orgId: string,
    filters: { accountId?: string; kind?: string; from?: string; to?: string; limit?: number },
  ) {
    const where: Prisma.FinanceFinancialTransactionWhereInput = { orgId };
    if (filters.accountId) where.accountId = filters.accountId;
    if (filters.kind) where.kind = filters.kind;
    if (filters.from || filters.to) {
      where.occurredAt = {
        ...(filters.from ? { gte: new Date(filters.from) } : {}),
        ...(filters.to ? { lte: new Date(filters.to) } : {}),
      };
    }
    return this.prisma.financeFinancialTransaction.findMany({
      where,
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: filters.limit ? Math.min(filters.limit, 500) : 200,
      select: TRANSACTION_SELECT,
    });
  }

  // -- Overview (previsto/pendente/realizado + inadimplência) ----------------

  /**
   * Visão agregada por período (filtro por dueDate). Buckets por status;
   * CANCELADO sai dos buckets (soma separada p/ auditoria). Inadimplência:
   * soma INADIMPLENTE + taxa sobre o total a receber do período
   * (previsto+pendente+recebido+inadimplente). CANCELADO fora da base.
   */
  async overview(orgId: string, from?: string, to?: string) {
    const dueDate =
      from || to
        ? {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          }
        : undefined;
    const recRows = await this.prisma.financeReceivable.groupBy({
      by: ['status'],
      where: { orgId, ...(dueDate ? { dueDate } : {}) },
      _sum: { amountCents: true },
    });
    const payRows = await this.prisma.financePayable.groupBy({
      by: ['status'],
      where: { orgId, ...(dueDate ? { dueDate } : {}) },
      _sum: { amountCents: true },
    });
    const accounts = await this.prisma.financeFinancialAccount.findMany({
      where: { orgId },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, type: true, balanceCents: true },
    });
    const bucket = (
      rows: Array<{ status: string; _sum: { amountCents: number | null } }>,
      statuses: string[],
    ) =>
      rows
        .filter((r) => statuses.includes(r.status))
        .reduce((acc, r) => acc + Number(r._sum.amountCents ?? 0), 0);
    const receivables = {
      previstoCents: bucket(recRows, ['PREVISTO']),
      pendenteCents: bucket(recRows, ['PENDENTE']),
      realizadoCents: bucket(recRows, ['RECEBIDO']),
      inadimplenteCents: bucket(recRows, ['INADIMPLENTE']),
      canceladoCents: bucket(recRows, ['CANCELADO']),
    };
    const payables = {
      previstoCents: bucket(payRows, ['PREVISTO']),
      pendenteCents: bucket(payRows, ['PENDENTE']),
      realizadoCents: bucket(payRows, ['PAGO']),
      canceladoCents: bucket(payRows, ['CANCELADO']),
    };
    const base =
      receivables.previstoCents + receivables.pendenteCents + receivables.realizadoCents + receivables.inadimplenteCents;
    const totalBalanceCents = accounts.reduce((acc, a) => acc + a.balanceCents, 0);
    return {
      period: { from: from ?? null, to: to ?? null },
      receivables: {
        ...receivables,
        delinquencyRate: base > 0 ? Number((receivables.inadimplenteCents / base).toFixed(4)) : 0,
      },
      payables,
      net: {
        previstoCents: receivables.previstoCents - payables.previstoCents,
        pendenteCents: receivables.pendenteCents - payables.pendenteCents,
        realizadoCents: receivables.realizadoCents - payables.realizadoCents,
      },
      accounts,
      totalBalanceCents,
    };
  }

  // -- Privados --------------------------------------------------------------

  private async requireCategory(orgId: string, categoryId: string, expectedType: string) {
    const row = await this.prisma.financeFinancialCategory.findFirst({
      where: { id: categoryId, orgId },
      select: CATEGORY_SELECT,
    });
    if (!row) throw new NotFoundException(`categoria ${categoryId} não encontrada`);
    if (!row.active) throw new UnprocessableEntityException('categoria inativa');
    if (row.type !== expectedType) {
      throw new UnprocessableEntityException(`categoria ${categoryId} é ${row.type}, esperado ${expectedType}`);
    }
    return row;
  }

  private async defaultCategory(orgId: string, type: string) {
    const code = type === 'INCOME' ? 'RECEITA_AVULSA' : 'DESPESA_AVULSA';
    try {
      return await this.prisma.financeFinancialCategory.create({
        data: {
          id: randomUUID(),
          orgId,
          code,
          name: type === 'INCOME' ? 'Receita avulsa' : 'Despesa avulsa',
          type,
        },
        select: CATEGORY_SELECT,
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
    const existing = await this.prisma.financeFinancialCategory.findUnique({
      where: { orgId_code: { orgId, code } },
      select: CATEGORY_SELECT,
    });
    if (!existing) throw new Error(`categoria padrão ${code} não encontrada`);
    return existing;
  }

  private async findTransactionByKey(orgId: string, key: string) {
    return this.prisma.financeFinancialTransaction.findFirst({
      where: { idempotencyKey: key, orgId },
      select: TRANSACTION_SELECT,
    });
  }

  private async findTransactionByReceivable(orgId: string, receivableId: string) {
    return this.prisma.financeFinancialTransaction.findFirst({
      where: { receivableId, orgId },
      orderBy: { createdAt: 'desc' },
      select: TRANSACTION_SELECT,
    });
  }

  private async findTransactionByPayable(orgId: string, payableId: string) {
    return this.prisma.financeFinancialTransaction.findFirst({
      where: { payableId, orgId },
      orderBy: { createdAt: 'desc' },
      select: TRANSACTION_SELECT,
    });
  }

  private async insertOutbox(
    tx: Prisma.TransactionClient,
    orgId: string,
    aggregate: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const eventId = randomUUID();
    await tx.financeFinanceOutbox.create({
      data: {
        id: randomUUID(),
        eventId,
        orgId,
        aggregate,
        aggregateId,
        type,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    return eventId;
  }
}
