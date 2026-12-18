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
  CancelDto,
  CheckoutOrderDto,
  ConfirmPaymentDto,
  CreateInvoiceDto,
  CreateRefundDto,
  CreateSubscriptionDto,
  RegisterPaymentDto,
  SyncCustomerDto,
} from './billing.dto';
import {
  BillingAggregate,
  IllegalTransitionError,
  assertTransition,
  buildInvoiceNumber,
  outboxTypeForPaymentStatus,
  paymentConfirmedEventId,
} from './billing-transitions';

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

// Selects espelham as antigas listas de colunas (contrato público inalterado).
const CUSTOMER_SELECT = {
  id: true,
  userId: true,
  asaasCustomerId: true,
  name: true,
  email: true,
  cpfCnpj: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BillingCustomerSelect;

const SUBSCRIPTION_SELECT = {
  id: true,
  customerId: true,
  asaasSubscriptionId: true,
  status: true,
  planRef: true,
  billingInterval: true,
  idempotencyKey: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  canceledAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BillingSubscriptionSelect;

const INVOICE_SELECT = {
  id: true,
  number: true,
  customerId: true,
  subscriptionId: true,
  orderId: true,
  asaasInvoiceId: true,
  status: true,
  billingInterval: true,
  productId: true,
  planRef: true,
  amountCents: true,
  discountCents: true,
  fineCents: true,
  interestCents: true,
  dueDate: true,
  paidAt: true,
  idempotencyKey: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BillingInvoiceSelect;

const PAYMENT_SELECT = {
  id: true,
  provider: true,
  externalId: true,
  customerId: true,
  invoiceId: true,
  amountCents: true,
  method: true,
  status: true,
  idempotencyKey: true,
  paidAt: true,
  version: true,
  occurredAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BillingPaymentSelect;

const REFUND_SELECT = {
  id: true,
  paymentId: true,
  provider: true,
  externalId: true,
  amountCents: true,
  status: true,
  idempotencyKey: true,
  reason: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BillingRefundSelect;

type InvoiceRow = Prisma.BillingInvoiceGetPayload<{ select: typeof INVOICE_SELECT }>;

// Fase 8: intervalos comerciais (espelham products.ProductPlan.billingInterval).
// Validação server-side em Subscription/Invoice/checkout (ROADMAP Fase 8).
export const BILLING_INTERVALS = ['MONTH', 'YEAR', 'ONE_TIME'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

function assertBillingInterval(v: unknown, where: string): asserts v is BillingInterval {
  if (typeof v !== 'string' || !(BILLING_INTERVALS as readonly string[]).includes(v)) {
    throw new BadRequestException(
      `${where}: billingInterval inválido (${String(v)}) — use MONTH, YEAR ou ONE_TIME`,
    );
  }
}

// Hook de pagamento confirmado: emite outbox `billing.payment.confirmed.v1`
// (lado access/licensing consome — NÃO implementado aqui). Consumidores
// idempotentes por eventId.
export const BILLING_OUTBOX_AGGREGATES = ['Payment', 'Invoice', 'Subscription', 'Refund'] as const;

// Fase 4 — Billing core. Persistência via Prisma/SQLite (schema único,
// models billing.*); sem acesso a outros domínios. Toda mutação insere o
// OutboxEvent na mesma transação (relay publica; consumidores idempotentes
// por eventId).
// Webhook controller: outro workstream — aqui só modelo + transições +
// hooks de aplicação (confirm/complete) reutilizáveis pelo pipeline.
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ilegal → 422 + alerta `billing.transition_rejected`, SEM sobrescrever
   * a linha (PROJECT.md §5). Chamado antes de qualquer UPDATE.
   */
  private reject(aggregate: BillingAggregate, from: string, to: string, err: IllegalTransitionError, extra: Record<string, unknown> = {}): never {
    this.logger.warn(
      JSON.stringify({
        event: 'billing.transition_rejected',
        aggregate,
        from,
        to,
        allowed: err.allowed,
        ...extra,
        at: new Date().toISOString(),
      }),
    );
    throw new UnprocessableEntityException(
      `transição ilegal em ${aggregate}: ${from} → ${to}`,
    );
  }

  private check(aggregate: BillingAggregate, from: string, to: string, extra: Record<string, unknown> = {}): void {
    try {
      assertTransition(aggregate, from, to);
    } catch (e) {
      if (e instanceof IllegalTransitionError) this.reject(aggregate, from, to, e, extra);
      throw e;
    }
  }

  // -- Customer espelho -------------------------------------------------

  async syncCustomer(dto: SyncCustomerDto) {
    // COALESCE(EXCLUDED.x, customers.x): campo ausente no payload preserva o atual.
    const update: Prisma.BillingCustomerUpdateInput = { updatedAt: new Date() };
    if (dto.asaasCustomerId != null) update.asaasCustomerId = dto.asaasCustomerId;
    if (dto.name != null) update.name = dto.name;
    if (dto.email != null) update.email = dto.email;
    if (dto.cpfCnpj != null) update.cpfCnpj = dto.cpfCnpj;
    try {
      return await this.prisma.billingCustomer.upsert({
        where: { userId: dto.userId },
        create: {
          id: randomUUID(),
          userId: dto.userId,
          asaasCustomerId: dto.asaasCustomerId ?? null,
          name: dto.name ?? null,
          email: dto.email ?? null,
          cpfCnpj: dto.cpfCnpj ?? null,
        },
        update,
        select: CUSTOMER_SELECT,
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new ConflictException('asaasCustomerId já vinculado a outro titular');
      }
      throw e;
    }
  }

  // -- Invoice ----------------------------------------------------------

  async createInvoice(dto: CreateInvoiceDto, idempotencyKey?: string) {
    // Replay: mesma chave → mesma fatura, sem duplicar nem reemitir outbox.
    if (idempotencyKey) {
      const existing = await this.findInvoiceByKey(idempotencyKey);
      if (existing) return existing;
    }
    if (dto.billingInterval !== undefined) assertBillingInterval(dto.billingInterval, 'invoice');
    if (dto.orderId) {
      const existing = await this.prisma.billingInvoice.findUnique({
        where: { orderId: dto.orderId },
        select: INVOICE_SELECT,
      });
      if (existing) return existing;
    }
    const year = new Date().getUTCFullYear();
    for (let attempt = 0; attempt < 5; attempt++) {
      const number = buildInvoiceNumber(year);
      try {
        return await this.prisma.billingInvoice.create({
          data: {
            id: randomUUID(),
            number,
            customerId: dto.customerId,
            subscriptionId: dto.subscriptionId ?? null,
            orderId: dto.orderId ?? null,
            asaasInvoiceId: dto.asaasInvoiceId ?? null,
            status: 'DRAFT',
            billingInterval: dto.billingInterval ?? null,
            productId: dto.productId ?? null,
            planRef: dto.planRef ?? null,
            promotionId: dto.promotionId ?? null,
            amountCents: dto.amountCents,
            discountCents: dto.discountCents ?? 0,
            fineCents: dto.fineCents ?? 0,
            interestCents: dto.interestCents ?? 0,
            // dueDate é obrigatório no banco: ausência segue erro interno (como no INSERT antigo).
            dueDate: new Date(dto.dueDate as string),
            idempotencyKey: idempotencyKey ?? null,
          },
          select: INVOICE_SELECT,
        });
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        // Colisão de number → regenera; colisão de chave/orderId (race) → replay.
        if (idempotencyKey) {
          const existing = await this.findInvoiceByKey(idempotencyKey);
          if (existing) return existing;
        }
        if (dto.orderId) {
          const existing = await this.prisma.billingInvoice.findUnique({
            where: { orderId: dto.orderId },
            select: INVOICE_SELECT,
          });
          if (existing) return existing;
        }
      }
    }
    throw new ConflictException('não foi possível gerar número de fatura único; tente novamente');
  }

  private async findInvoiceByKey(key: string) {
    return this.prisma.billingInvoice.findUnique({
      where: { idempotencyKey: key },
      select: INVOICE_SELECT,
    });
  }

  async getInvoice(id: string) {
    const row = await this.prisma.billingInvoice.findUnique({
      where: { id },
      select: INVOICE_SELECT,
    });
    if (!row) throw new NotFoundException(`invoice ${id} não encontrada`);
    return row;
  }

  /**
   * Lista faturas (leitura admin). Paginação keyset ordenada
   * ("createdAt", id); cursor = id opaco (nunca offset); teto 100.
   * Filtros: status exato, dueDate em [dueFrom, dueTo].
   */
  async listInvoices(filters: {
    status?: string;
    dueFrom?: string;
    dueTo?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ data: unknown[]; meta: { nextCursor: string | null; limit: number } }> {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);
    const where: Prisma.BillingInvoiceWhereInput = {};
    if (filters.status) where.status = filters.status;
    if (filters.dueFrom || filters.dueTo) {
      where.dueDate = {
        ...(filters.dueFrom ? { gte: new Date(filters.dueFrom) } : {}),
        ...(filters.dueTo ? { lte: new Date(filters.dueTo) } : {}),
      };
    }
    if (filters.cursor) {
      const anchor = await this.prisma.billingInvoice.findUnique({
        where: { id: filters.cursor },
        select: { createdAt: true, id: true },
      });
      // Cursor desconhecido → ignora (começa do início; documentado).
      if (anchor) {
        where.AND = [
          {
            OR: [
              { createdAt: { gt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { gt: anchor.id } },
            ],
          },
        ];
      }
    }
    const rows = await this.prisma.billingInvoice.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: INVOICE_SELECT,
    });
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    return {
      data,
      meta: { nextCursor: hasMore && data.length > 0 ? data[data.length - 1]!.id : null, limit },
    };
  }

  /**
   * Payments da fatura (leitura admin). 404 se a fatura não existe;
   * fatura existente sem payments → [] honesto.
   */
  async listInvoicePayments(invoiceId: string) {
    await this.getInvoice(invoiceId); // 404 sem PII se ausente
    return this.prisma.billingPayment.findMany({
      where: { invoiceId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 100,
      select: PAYMENT_SELECT,
    });
  }

  /**
   * Emissão (DRAFT → PENDING). Sem rota de emissão a fatura nunca sai do
   * rascunho — telas admin precisam deste passo (assertTransition permite
   * DRAFT → PENDING/OVERDUE/PAID/CANCELLED).
   */
  async emitInvoice(id: string) {
    const current = await this.getInvoice(id);
    this.check('invoice', current.status, 'PENDING', { invoiceId: id });
    if (current.status === 'PENDING') return current; // replay idempotente
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.billingInvoice.update({
        where: { id },
        data: { status: 'PENDING' },
        select: INVOICE_SELECT,
      });
      await this.insertOutbox(tx, 'Invoice', id, 'InvoiceEmitted', { invoiceId: id });
      return row;
    });
  }

  async cancelInvoice(id: string, dto: CancelDto) {
    const current = await this.getInvoice(id);
    this.check('invoice', current.status, 'CANCELLED', { invoiceId: id });
    if (current.status === 'CANCELLED') return current; // replay idempotente
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.billingInvoice.update({
        where: { id },
        data: { status: 'CANCELLED' },
        select: INVOICE_SELECT,
      });
      await this.insertOutbox(tx, 'Invoice', id, 'InvoiceCancelled', {
        invoiceId: id,
        reason: dto.reason,
      });
      return row;
    });
  }

  // -- Checkout pós-pagamento real (Fase 8) -------------------------------
  // Cria invoice PENDING idempotente por orderId (UNIQUE) e devolve a sessão
  // PENDING — nunca `done`: a licença só nasce no PaymentConfirmed
  // (issueFromPayment, lado licensing). Reaproveita createInvoice +
  // emitInvoice (DRAFT → PENDING + outbox InvoiceEmitted).
  async createCheckoutOrder(dto: CheckoutOrderDto) {
    assertBillingInterval(dto.billingInterval, 'checkout');
    const replay = await this.findCheckoutByOrder(dto.orderId);
    if (replay) return replay;
    const invoice = await this.createInvoice(
      {
        customerId: dto.customerId,
        orderId: dto.orderId,
        amountCents: dto.amountCents,
        billingInterval: dto.billingInterval,
        productId: dto.productId,
        planRef: dto.planRef,
        promotionId: dto.promotionId,
        dueDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      },
      `checkout:${dto.orderId}`,
    );
    const pending = invoice.status === 'PENDING' ? invoice : await this.emitInvoice(invoice.id);
    return this.toCheckoutSession(pending);
  }

  /** Sessão por orderId: invoice + payments + status derivado (sem PII além do necessário). */
  async getCheckoutOrder(orderId: string) {
    const session = await this.findCheckoutByOrder(orderId);
    if (!session) throw new NotFoundException(`checkout order ${orderId} não encontrado`);
    return session;
  }

  private async findCheckoutByOrder(orderId: string) {
    const invoice = await this.prisma.billingInvoice.findUnique({
      where: { orderId },
      select: INVOICE_SELECT,
    });
    if (!invoice) return null;
    return this.toCheckoutSession(invoice);
  }

  private async toCheckoutSession(invoice: InvoiceRow) {
    const payments = await this.prisma.billingPayment.findMany({
      where: { invoiceId: invoice.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 10,
      select: PAYMENT_SELECT,
    });
    const confirmed = payments.some((p) => p.status === 'CONFIRMED');
    return {
      orderId: invoice.orderId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      amountCents: invoice.amountCents,
      billingInterval: invoice.billingInterval ?? null,
      status: confirmed ? 'PAID' : invoice.status,
      payments: payments.map((p) => ({
        id: p.id,
        provider: p.provider,
        status: p.status,
        paidAt: p.paidAt ?? null,
      })),
    };
  }

  /**
   * Contexto p/ issue-from-payment (Fase 8, interno worker→API).
   * Junta payment + invoice (refs opacas do pedido) + userId do titular
   * (billing.Customer.userId = customers.Customer.id) — tudo do próprio
   * domínio, sem leitura cross-schema. 404 opaco se qualquer peça ausente.
   */
  async getIssueContext(paymentId: string) {
    const payment = await this.getPayment(paymentId);
    if (!payment.invoiceId) throw new NotFoundException(`payment ${paymentId} sem fatura vinculada`);
    const invoice = await this.getInvoice(payment.invoiceId);
    const customer = await this.prisma.billingCustomer.findUnique({
      where: { id: payment.customerId },
      select: CUSTOMER_SELECT,
    });
    if (!customer) throw new NotFoundException(`customer do payment ${paymentId} não encontrado`);
    return {
      payment: {
        id: payment.id,
        externalId: payment.externalId,
        amountCents: payment.amountCents,
        status: payment.status,
        paidAt: payment.paidAt ?? null,
      },
      invoice: {
        id: invoice.id,
        orderId: invoice.orderId ?? null,
        productId: invoice.productId ?? null,
        planRef: invoice.planRef ?? null,
        billingInterval: invoice.billingInterval ?? null,
        promotionId: (invoice as { promotionId?: string | null }).promotionId ?? null,
        status: invoice.status,
      },
      ownerUserId: customer.userId,
    };
  }

  // -- Subscription -----------------------------------------------------

  async createSubscription(dto: CreateSubscriptionDto, idempotencyKey?: string) {
    const key = idempotencyKey ?? randomUUID();
    if (dto.billingInterval !== undefined) assertBillingInterval(dto.billingInterval, 'subscription');
    const existing = await this.prisma.billingSubscription.findUnique({
      where: { idempotencyKey: key },
      select: SUBSCRIPTION_SELECT,
    });
    if (existing) return existing; // replay
    try {
      return await this.prisma.billingSubscription.create({
        data: {
          id: randomUUID(),
          customerId: dto.customerId,
          asaasSubscriptionId: dto.asaasSubscriptionId ?? null,
          status: 'DRAFT',
          planRef: dto.planRef ?? null,
          billingInterval: dto.billingInterval ?? null,
          idempotencyKey: key,
          currentPeriodStart: dto.currentPeriodStart ? new Date(dto.currentPeriodStart) : null,
          currentPeriodEnd: dto.currentPeriodEnd ? new Date(dto.currentPeriodEnd) : null,
        },
        select: SUBSCRIPTION_SELECT,
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        // Race na chave (replay concorrente) ou asaasSubscriptionId duplicado.
        const replay = await this.prisma.billingSubscription.findUnique({
          where: { idempotencyKey: key },
          select: SUBSCRIPTION_SELECT,
        });
        if (replay) return replay;
        throw new ConflictException('asaasSubscriptionId já vinculado a outra subscription');
      }
      throw e;
    }
  }

  async getSubscription(id: string) {
    const row = await this.prisma.billingSubscription.findUnique({
      where: { id },
      select: SUBSCRIPTION_SELECT,
    });
    if (!row) throw new NotFoundException(`subscription ${id} não encontrada`);
    return row;
  }

  /**
   * Leitura espelho do titular p/ telas admin (nome/e-mail p/ listagens).
   * Sem PII sensível (só o já mascarado em suporte). 404 sem vazar existência.
   */
  async getCustomer(userId: string) {
    const row = await this.prisma.billingCustomer.findUnique({
      where: { userId },
      select: CUSTOMER_SELECT,
    });
    if (!row) throw new NotFoundException(`customer ${userId} não encontrado`);
    return row;
  }

  /**
   * Faturas do titular (leitura customer). Resolve o billing customer a partir
   * da identidade (JWT) e devolve as invoices vinculadas; sem perfil de billing
   * (ainda não comprou) → [] honesto, sem vazar existência.
   */
  async listMyInvoices(userId: string): Promise<unknown[]> {
    let customer: { id: string } | null = null;
    try {
      customer = (await this.getCustomer(userId)) as { id: string };
    } catch {
      return [];
    }
    return this.prisma.billingInvoice.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: INVOICE_SELECT,
    });
  }

  async listMySubscriptions(userId: string): Promise<unknown[]> {
    let customer: { id: string } | null = null;
    try {
      customer = (await this.getCustomer(userId)) as { id: string };
    } catch {
      return [];
    }
    return this.prisma.billingSubscription.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: SUBSCRIPTION_SELECT,
    });
  }

  /**
   * Lista subscriptions (leitura admin). Paginação keyset ordenada
   * ("createdAt", id); cursor = id opaco (nunca offset); teto 100.
   */
  async listSubscriptions(filters: {
    status?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ data: unknown[]; meta: { nextCursor: string | null; limit: number } }> {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);
    const where: Prisma.BillingSubscriptionWhereInput = {};
    if (filters.status) where.status = filters.status;
    if (filters.cursor) {
      const anchor = await this.prisma.billingSubscription.findUnique({
        where: { id: filters.cursor },
        select: { createdAt: true, id: true },
      });
      // Cursor desconhecido → ignora (começa do início; documentado).
      if (anchor) {
        where.AND = [
          {
            OR: [
              { createdAt: { gt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { gt: anchor.id } },
            ],
          },
        ];
      }
    }
    const rows = await this.prisma.billingSubscription.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      // Enriquece com a fatura mais recente (valor + vencimento p/ telas admin)
      // no lugar do LEFT JOIN LATERAL do SQL antigo.
      select: {
        id: true,
        customerId: true,
        asaasSubscriptionId: true,
        status: true,
        planRef: true,
        idempotencyKey: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        canceledAt: true,
        createdAt: true,
        updatedAt: true,
        invoices: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { amountCents: true, dueDate: true },
        },
      },
    });
    const hasMore = rows.length > limit;
    const page = (hasMore ? rows.slice(0, limit) : rows).map(({ invoices, ...sub }) => ({
      ...sub,
      lastInvoiceAmountCents: invoices[0]?.amountCents ?? null,
      lastInvoiceDueDate: invoices[0]?.dueDate ?? null,
    }));
    return {
      data: page,
      meta: { nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.id : null, limit },
    };
  }

  /**
   * Ativação (DRAFT → ACTIVE). Sem rota HTTP própria: chamada pelo
   * pipeline de webhook/reconciliação (outro workstream) após a primeira
   * cobrança confirmada no provider.
   */
  async activateSubscription(id: string) {
    const current = await this.getSubscription(id);
    this.check('subscription', current.status, 'ACTIVE', { subscriptionId: id });
    if (current.status === 'ACTIVE') return current;
    return this.prisma.billingSubscription.update({
      where: { id },
      data: { status: 'ACTIVE' },
      select: SUBSCRIPTION_SELECT,
    });
  }

  async cancelSubscription(id: string, dto: CancelDto) {
    const current = await this.getSubscription(id);
    this.check('subscription', current.status, 'CANCELLED', { subscriptionId: id });
    if (current.status === 'CANCELLED') return current;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.billingSubscription.update({
        where: { id },
        data: { status: 'CANCELLED', canceledAt: new Date() },
        select: SUBSCRIPTION_SELECT,
      });
      await this.insertOutbox(tx, 'Subscription', id, 'SubscriptionCancelled', {
        subscriptionId: id,
        reason: dto.reason,
      });
      return row;
    });
  }

  // -- Payment ----------------------------------------------------------

  /**
   * Registra pagamento do provider. Idempotente por
   * UNIQUE(provider, externalId): conflito → replay
   * retorna a linha existente (PROJECT.md §5 — duplicate → 200, aqui:
   * retorna o existente sem duplicar nem reemitir outbox).
   */
  async registerPayment(dto: RegisterPaymentDto, idempotencyKey?: string) {
    const key = idempotencyKey ?? randomUUID();
    if (dto.invoiceId) await this.getInvoice(dto.invoiceId); // FK intra-DB válida (404 se ausente)
    try {
      return await this.prisma.billingPayment.create({
        data: {
          id: randomUUID(),
          provider: dto.provider,
          externalId: dto.externalId,
          customerId: dto.customerId,
          invoiceId: dto.invoiceId ?? null,
          amountCents: dto.amountCents,
          method: dto.method ?? null,
          status: 'PENDING',
          idempotencyKey: key,
          version: 1,
        },
        select: PAYMENT_SELECT,
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Conflito: replay — retorna o existente sem duplicar.
      const existing = await this.prisma.billingPayment.findUnique({
        where: { provider_externalId: { provider: dto.provider, externalId: dto.externalId } },
        select: PAYMENT_SELECT,
      });
      if (existing) return existing;
      // Race rara na idempotencyKey com externalId distinto: replay pela chave.
      const byKey = await this.prisma.billingPayment.findUnique({
        where: { idempotencyKey: key },
        select: PAYMENT_SELECT,
      });
      if (byKey) return byKey;
      throw new ConflictException('pagamento não pôde ser registrado; tente novamente');
    }
  }

  async getPayment(id: string) {
    const row = await this.prisma.billingPayment.findUnique({
      where: { id },
      select: PAYMENT_SELECT,
    });
    if (!row) throw new NotFoundException(`payment ${id} não encontrado`);
    return row;
  }

  /**
   * Hook de pagamento confirmado (PROJECT.md §5): exige `paidAt + amount`
   * casando; fora de ordem (version/occurredAt antigo) nunca regride
   * terminal — retorna o atual sem sobrescrever. Emite outbox com o
   * tópico canônico `billing.payment.confirmed.v1` (lado access/licensing
   * consome — fora deste módulo).
   * Fatura vinculada (PENDING/OVERDUE) vira PAID na mesma transação.
   *
   * Guarda de concorrência: `getPayment()` + `check()` rodam FORA da txn,
   * então dois webhooks duplicados do provedor podem passar nos dois
   * juntos. O `status <> 'CONFIRMED'` no WHERE é o backstop atômico — o
   * perdedor casa 0 linhas, sai sem escrever e devolve o estado atual
   * (replay idempotente, não erro). O outbox usa eventId determinístico
   * (`paymentConfirmedEventId(payment.id)`) + UNIQUE(eventId), então nunca
   * há 2 linhas de `billing.payment.confirmed.v1` para o mesmo pagamento.
   */
  async confirmPayment(id: string, dto: ConfirmPaymentDto) {
    const current = await this.getPayment(id);
    if (current.amountCents !== dto.amountCents) {
      this.logger.warn(
        JSON.stringify({
          event: 'billing.payment_amount_mismatch',
          paymentId: id,
          expected: current.amountCents,
          received: dto.amountCents,
          at: new Date().toISOString(),
        }),
      );
      throw new UnprocessableEntityException('valor divergente do pagamento registrado');
    }
    if (current.status === 'CONFIRMED') return current; // replay idempotente
    this.check('payment', current.status, 'CONFIRMED', { paymentId: id });
    // Fora de ordem: evento mais antigo que o estado atual não aplica.
    if (typeof current.version === 'number' && dto.version != null && dto.version < current.version) {
      this.logger.warn(
        JSON.stringify({
          event: 'billing.stale_event_ignored',
          paymentId: id,
          storedVersion: current.version,
          incomingVersion: dto.version,
          at: new Date().toISOString(),
        }),
      );
      return current;
    }
    const result = await this.prisma.$transaction(async (tx) => {
      // Guarda de status no WHERE: o pagamento só é confirmado se ainda não
      // estiver CONFIRMED no momento da escrita (backstop atômico).
      const updated = await tx.billingPayment.updateMany({
        where: { id, status: { not: 'CONFIRMED' } },
        data: {
          status: 'CONFIRMED',
          paidAt: new Date(dto.paidAt),
          version: dto.version ?? current.version + 1,
          ...(dto.occurredAt ? { occurredAt: new Date(dto.occurredAt) } : {}),
        },
      });
      if (updated.count === 0) {
        // Perdedor da race (webhook duplicado): replay idempotente, sem
        // segunda linha `billing.payment.confirmed.v1` no outbox e sem 500.
        return null;
      }
      const payment = await tx.billingPayment.findUniqueOrThrow({
        where: { id },
        select: PAYMENT_SELECT,
      });
      let invoice: InvoiceRow | null = null;
      if (payment.invoiceId) {
        const inv = await tx.billingInvoice.findUnique({
          where: { id: payment.invoiceId },
          select: INVOICE_SELECT,
        });
        if (inv && (inv.status === 'PENDING' || inv.status === 'OVERDUE')) {
          invoice = await tx.billingInvoice.update({
            where: { id: inv.id },
            data: { status: 'PAID', paidAt: new Date(dto.paidAt) },
            select: INVOICE_SELECT,
          });
        } else if (inv) {
          invoice = inv;
        }
      }
      // `type` do outbox = tópico canônico da fila (fonte única:
      // billing-transitions.ts) — o relay publica por ele e `routeBillingTopic`
      // roteia `billing.payment.confirmed.v1` p/ o fan-out. `CONFIRMED` sempre
      // tem tópico: o guard só estreita `string | null` p/ `string`.
      const outboxType = outboxTypeForPaymentStatus('CONFIRMED');
      if (!outboxType) throw new Error('CONFIRMED sem tópico de outbox');
      await this.insertOutbox(
        tx,
        'Payment',
        id,
        outboxType,
        {
          paymentId: id,
          invoiceId: payment.invoiceId,
          provider: payment.provider,
          externalId: payment.externalId,
          amountCents: payment.amountCents,
          paidAt: dto.paidAt,
        },
        // eventId determinístico: mesmo pagamento → mesmo fato de negócio →
        // mesmo eventId. Prefixo `billing:payment-confirmed:` (mesmo de
        // billing-flow.service) — 3 segmentos, exigido pelo `jobId = eventId`
        // do relay da fila (ver billing-transitions.ts); não colide com `recon:`
        // (isReconEventId) nem depende de `externalId`, que só é único por
        // (provider, id).
        paymentConfirmedEventId(payment.id),
      );
      return { payment, invoice };
    });
    if (!result) return this.getPayment(id);
    return result;
  }

  // -- Refund -----------------------------------------------------------

  async createRefund(paymentId: string, dto: CreateRefundDto, idempotencyKey?: string) {
    const payment = await this.getPayment(paymentId);
    if (payment.status !== 'CONFIRMED') {
      this.logger.warn(
        JSON.stringify({
          event: 'billing.transition_rejected',
          aggregate: 'refund',
          from: payment.status,
          to: 'REQUESTED',
          reason: 'refund exige pagamento CONFIRMED',
          paymentId,
          at: new Date().toISOString(),
        }),
      );
      throw new UnprocessableEntityException('reembolso exige pagamento CONFIRMED');
    }
    const key = idempotencyKey ?? randomUUID();
    const existing = await this.prisma.billingRefund.findUnique({
      where: { idempotencyKey: key },
      select: REFUND_SELECT,
    });
    if (existing) return existing; // replay
    try {
      return await this.prisma.$transaction(async (tx) => {
        const refund = await tx.billingRefund.create({
          data: {
            id: randomUUID(),
            paymentId,
            provider: payment.provider,
            externalId: dto.externalId ?? null,
            amountCents: dto.amountCents,
            status: 'REQUESTED',
            idempotencyKey: key,
            reason: dto.reason ?? null,
          },
          select: REFUND_SELECT,
        });
        await this.insertOutbox(tx, 'Refund', refund.id, 'RefundRequested', {
          refundId: refund.id,
          paymentId,
          amountCents: dto.amountCents,
          reason: dto.reason ?? null,
        });
        return refund;
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const replay = await this.prisma.billingRefund.findUnique({
          where: { idempotencyKey: key },
          select: REFUND_SELECT,
        });
        if (replay) return replay;
        throw new ConflictException('externalId de reembolso já utilizado');
      }
      throw e;
    }
  }

  async getRefund(id: string) {
    const row = await this.prisma.billingRefund.findUnique({
      where: { id },
      select: REFUND_SELECT,
    });
    if (!row) throw new NotFoundException(`refund ${id} não encontrado`);
    return row;
  }

  /**
   * `eventId` explícito = fato de negócio determinístico: o UNIQUE(eventId)
   * do banco é o backstop (conflito ignorado, como o antigo
   * `ON CONFLICT ("eventId") DO NOTHING`). Sem o param, mantém o
   * comportamento anterior (UUID + falha dura).
   */
  private async insertOutbox(
    tx: Prisma.TransactionClient,
    aggregate: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
    eventId?: string,
  ): Promise<string> {
    const eid = eventId ?? randomUUID();
    try {
      await tx.billingOutboxEvent.create({
        data: {
          id: randomUUID(),
          eventId: eid,
          aggregate,
          aggregateId,
          type,
          payload: payload as Prisma.InputJsonValue,
        },
      });
    } catch (e) {
      if (!eventId || !isUniqueViolation(e)) throw e;
    }
    return eid;
  }
}
