// Consumidor FinanceSyncService — sync billing→finance (Fase 5,
// PROJECT.md §5). NÃO reescreve billing core nem finance core
// (LedgerEntry/PayoutRequest intactos): só consome envelopes do outbox
// billing e escreve as tabelas do domínio finance.
//
// Efeitos por tipo (sempre na MESMA transação do `FinanceFinanceProcessedEvent`):
// - PaymentConfirmed → upsert Receivable RECEBIDO + Transaction INCOME.
// - PaymentFailed/Expired → Receivable INADIMPLENTE se vencido.
// - InvoiceOverdue → Receivable INADIMPLENTE + evento.
// - RefundCompleted → Payable PAGO + Transaction EXPENSE (parcial vs total
//   classificado; o flip billing Payment→PARTIALLY_REFUNDED/REFUNDED é
//   TODO do billing core — escrita cross-schema é proibida).
// - SubscriptionActivated/Cancelled → invalida ProjectionSnapshot.
//
// Idempotência: `create` do ProcessedEvent com UNIQUE(eventId) (P2002 →
// replay `{ duplicate: true }` sem reaplicar). Lançamentos têm dupla guarda:
// `UNIQUE(eventId)` + `UNIQUE(provider, externalId)`. Fora de ordem nunca
// regride RECEBIDO/PAGO (ver `sync.transitions.ts`).
//
// Outbox finance (mesmo contrato do relay billing): FinanceTransactionPosted,
// ReceivableOverdue, ProjectionRecomputed → audit/reporting/notifications.

import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  classifyRefund,
  isOverdue,
  normalizeFinanceTopic,
  shouldApplyFinanceEvent,
} from './sync.transitions';

export interface FinanceEnvelope {
  eventId: string;
  type?: string;
  topic?: string;
  payload?: Record<string, unknown>;
  occurredAt?: string;
  version?: number;
}

export type FinanceSyncResult =
  | { status: 'applied'; eventId: string; type: string; outbox: string[] }
  | { status: 'duplicate'; eventId: string }
  | { status: 'noop'; eventId: string; reason: string };

export interface FinanceSyncMetrics {
  inc(name: 'finance.sync.received' | 'finance.sync.applied' | 'finance.sync.duplicate' | 'finance.sync.noop'): void;
}

/**
 * `id` determinístico do marcador de invalidação por namespace
 * (`global | org:<id>`): mesmo namespace → mesma linha, então o
 * `ON CONFLICT (id)` arbitra na PK e o sync mantém 1 marcador por
 * namespace sem depender do UNIQUE de `scope` (removido em
 * 20261017000000 — o core precisa de 1 snapshot por PERÍODO, logo
 * `scope` deixou de ser único). Mesmo prefixo de chave do store
 * (`snapshotIdOf` usa `scope:refDate:premisesHash`), sem colisão.
 */
export function projectionMarkerIdOf(scope: string): string {
  return createHash('sha256').update(`sync-projection-marker:${scope}`).digest('hex');
}

class NoopFinanceSyncMetrics implements FinanceSyncMetrics {
  inc(): void {
    /* default sem backend */
  }
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** String ISO → Date (null/inválida → null, como o `::timestamptz` de NULL). */
function dateOrNull(v: string | null | undefined): Date | null {
  if (v == null || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isoOf(v: Date | null): string | null {
  return v ? v.toISOString() : null;
}

@Injectable()
export class FinanceSyncService {
  private readonly logger = new Logger(FinanceSyncService.name);
  private metrics: FinanceSyncMetrics = new NoopFinanceSyncMetrics();

  constructor(private readonly prisma: PrismaService) {}

  withMetrics(metrics: FinanceSyncMetrics): this {
    this.metrics = metrics;
    return this;
  }

  /** Entrada do consumidor (controller interno + worker). Roteia por tipo normalizado. */
  async handleEnvelope(envelope: FinanceEnvelope): Promise<FinanceSyncResult> {
    const eventId = str(envelope?.eventId) ?? '';
    if (!eventId) throw new Error('eventId obrigatório');
    const type = normalizeFinanceTopic(
      str(envelope.type) ?? str(envelope.topic) ?? '',
    );
    this.metrics.inc('finance.sync.received');
    if (!type) {
      this.metrics.inc('finance.sync.noop');
      return { status: 'noop', eventId, reason: 'tipo-desconhecido' };
    }
    const occurredAt = dateOrNull(str(envelope.occurredAt) ?? str(envelope.payload?.occurredAt));
    const out = await this.prisma.$transaction(async (tx) => {
      try {
        await tx.financeFinanceProcessedEvent.create({
          data: { id: randomUUID(), eventId, type, occurredAt },
        });
      } catch (e) {
        if (isUniqueViolation(e)) return { duplicate: true as const };
        throw e;
      }
      const outbox: string[] = [];
      switch (type) {
        case 'PaymentConfirmed':
          await this.applyPaymentConfirmed(tx, eventId, envelope, outbox);
          break;
        case 'PaymentFailed':
        case 'PaymentExpired':
          await this.applyPaymentFailed(tx, eventId, envelope, type, outbox);
          break;
        case 'InvoiceOverdue':
          await this.applyInvoiceOverdue(tx, eventId, envelope, outbox);
          break;
        case 'RefundCompleted':
          await this.applyRefundCompleted(tx, eventId, envelope, outbox);
          break;
        case 'SubscriptionActivated':
        case 'SubscriptionCancelled':
          await this.applySubscriptionProjection(tx, eventId, envelope, type, outbox);
          break;
      }
      return { duplicate: false as const, outbox };
    });
    if (out.duplicate) {
      this.metrics.inc('finance.sync.duplicate');
      return { status: 'duplicate', eventId };
    }
    if (out.outbox.length === 0) {
      this.metrics.inc('finance.sync.noop');
      return { status: 'noop', eventId, reason: 'sem-efeito' };
    }
    this.metrics.inc('finance.sync.applied');
    return { status: 'applied', eventId, type, outbox: out.outbox };
  }

  // -- PaymentConfirmed → Receivable RECEBIDO + Transaction INCOME ----------

  private async applyPaymentConfirmed(
    tx: Prisma.TransactionClient,
    eventId: string,
    envelope: FinanceEnvelope,
    outbox: string[],
  ): Promise<void> {
    const p = envelope.payload ?? {};
    const provider = str(p.provider) ?? 'ASAAS';
    const externalId = str(p.externalId) ?? str(p.paymentExternalId);
    const amountCents = num(p.amountCents);
    if (!externalId || amountCents == null) {
      this.logger.warn(
        JSON.stringify({ event: 'finance.sync.sem-identidade', eventId, at: new Date().toISOString() }),
      );
      return;
    }
    const occurred = str(p.occurredAt) ?? str(p.paidAt) ?? envelope.occurredAt ?? null;
    const version = num(p.version) ?? envelope.version ?? null;
    const existing = await tx.financeReceivable.findFirst({ where: { provider, externalId } });
    let receivableId: string;
    if (!existing) {
      const ins = await tx.financeReceivable.create({
        data: {
          id: randomUUID(),
          customerId: str(p.customerId) ?? null,
          invoiceId: str(p.invoiceId) ?? null,
          provider,
          externalId,
          amountCents,
          status: 'RECEBIDO',
          version: version ?? 1,
          occurredAt: dateOrNull(occurred),
          dueDate: dateOrNull(str(p.dueDate)),
          paidAt: dateOrNull(str(p.paidAt) ?? occurred),
        },
      });
      receivableId = ins.id;
    } else {
      const gate = shouldApplyFinanceEvent({
        currentStatus: existing.status,
        currentOccurredAt: isoOf(existing.occurredAt),
        currentVersion: existing.version,
        incomingOccurredAt: occurred,
        incomingVersion: version,
      });
      if (!gate.apply) {
        this.logger.warn(
          JSON.stringify({ event: 'finance.sync.stale-ignored', eventId, reason: gate.reason, at: new Date().toISOString() }),
        );
        return;
      }
      const occurredDate = dateOrNull(occurred);
      const paidDate = dateOrNull(str(p.paidAt) ?? occurred);
      const upd = await tx.financeReceivable.update({
        where: { id: existing.id },
        data: {
          status: 'RECEBIDO',
          amountCents,
          version: version ?? existing.version + 1,
          ...(occurredDate ? { occurredAt: occurredDate } : {}),
          ...(paidDate ? { paidAt: paidDate } : {}),
        },
      });
      receivableId = upd.id;
    }
    // Lançamento INCOME — dupla guarda: UNIQUE(eventId) e
    // UNIQUE(provider, externalId) (replay ou segunda via do mesmo pagamento
    // nunca duplica saldo).
    let transactionId: string;
    try {
      const txn = await tx.financeFinancialTransaction.create({
        data: {
          id: randomUUID(),
          kind: 'INCOME',
          amountCents,
          provider,
          externalId,
          eventId,
          receivableId,
          payableId: null,
          occurredAt: dateOrNull(occurred),
        },
      });
      transactionId = txn.id;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const dup = await tx.financeFinancialTransaction.findFirst({
        where: { OR: [{ eventId }, { provider, externalId }] },
        select: { id: true },
      });
      this.logger.warn(
        JSON.stringify({
          event: 'finance.sync.transaction-duplicate', eventId,
          transactionId: dup ? dup.id : null,
          at: new Date().toISOString(),
        }),
      );
      return; // sem outbox nova: efeito econômico já lançado
    }
    await this.emitOutbox(tx, 'Receivable', receivableId, 'FinanceTransactionPosted', {
      eventId,
      kind: 'INCOME',
      provider,
      externalId,
      amountCents,
      receivableId,
      transactionId,
    });
    outbox.push('FinanceTransactionPosted');
  }

  // -- PaymentFailed/Expired → INADIMPLENTE se vencido ---------------------

  private async applyPaymentFailed(
    tx: Prisma.TransactionClient,
    eventId: string,
    envelope: FinanceEnvelope,
    type: 'PaymentFailed' | 'PaymentExpired',
    outbox: string[],
  ): Promise<void> {
    const p = envelope.payload ?? {};
    const provider = str(p.provider) ?? 'ASAAS';
    const externalId = str(p.externalId) ?? str(p.paymentExternalId);
    if (!externalId) {
      this.logger.warn(JSON.stringify({ event: 'finance.sync.sem-identidade', eventId, at: new Date().toISOString() }));
      return;
    }
    const occurred = str(p.occurredAt) ?? envelope.occurredAt ?? null;
    const version = num(p.version) ?? envelope.version ?? null;
    const existing = await tx.financeReceivable.findFirst({ where: { provider, externalId } });
    const amountCents = num(p.amountCents);
    if (!existing && amountCents == null) return; // sem valor: nada a espelhar
    const dueDate = str(p.dueDate) ?? (existing ? isoOf(existing.dueDate) : null);
    const overdue = isOverdue(dueDate);
    let receivableId: string;
    if (!existing) {
      const ins = await tx.financeReceivable.create({
        data: {
          id: randomUUID(),
          customerId: str(p.customerId) ?? null,
          invoiceId: str(p.invoiceId) ?? null,
          provider,
          externalId,
          amountCents: amountCents ?? 0,
          status: overdue ? 'INADIMPLENTE' : 'PENDENTE',
          version: version ?? 1,
          occurredAt: dateOrNull(occurred),
          dueDate: dateOrNull(dueDate),
          paidAt: null,
        },
      });
      receivableId = ins.id;
    } else {
      const gate = shouldApplyFinanceEvent({
        currentStatus: existing.status,
        currentOccurredAt: isoOf(existing.occurredAt),
        currentVersion: existing.version,
        incomingOccurredAt: occurred,
        incomingVersion: version,
      });
      if (!gate.apply) {
        this.logger.warn(
          JSON.stringify({ event: 'finance.sync.stale-ignored', eventId, reason: gate.reason, at: new Date().toISOString() }),
        );
        return; // terminal RECEBIDO nunca regride p/ falha
      }
      const next = overdue ? 'INADIMPLENTE' : existing.status;
      const occurredDate = dateOrNull(occurred);
      const dueDateValue = dateOrNull(dueDate);
      const upd = await tx.financeReceivable.update({
        where: { id: existing.id },
        data: {
          status: next,
          version: version ?? existing.version + 1,
          ...(occurredDate ? { occurredAt: occurredDate } : {}),
          ...(dueDateValue ? { dueDate: dueDateValue } : {}),
        },
      });
      receivableId = upd.id;
      if (next !== 'INADIMPLENTE') return; // ainda não vencido: sem evento
    }
    if (!overdue) return;
    void type;
    await this.emitOutbox(tx, 'Receivable', receivableId, 'ReceivableOverdue', {
      eventId,
      provider,
      externalId,
      amountCents: amountCents ?? (existing ? existing.amountCents : null),
      dueDate,
    });
    outbox.push('ReceivableOverdue');
  }

  // -- InvoiceOverdue → INADIMPLENTE + evento --------------------------------

  private async applyInvoiceOverdue(
    tx: Prisma.TransactionClient,
    eventId: string,
    envelope: FinanceEnvelope,
    outbox: string[],
  ): Promise<void> {
    const p = envelope.payload ?? {};
    const invoiceId = str(p.invoiceId);
    const provider = str(p.provider) ?? 'ASAAS';
    const externalId = str(p.asaasInvoiceId) ?? (invoiceId ? `invoice:${invoiceId}` : null);
    if (!externalId) {
      this.logger.warn(JSON.stringify({ event: 'finance.sync.sem-identidade', eventId, at: new Date().toISOString() }));
      return;
    }
    const occurred = str(p.occurredAt) ?? envelope.occurredAt ?? null;
    const version = num(p.version) ?? envelope.version ?? null;
    const existing = await tx.financeReceivable.findFirst({ where: { provider, externalId } });
    let receivableId: string;
    let amountCents = num(p.amountCents);
    if (!existing) {
      if (amountCents == null) return;
      const ins = await tx.financeReceivable.create({
        data: {
          id: randomUUID(),
          customerId: str(p.customerId) ?? null,
          invoiceId,
          provider,
          externalId,
          amountCents,
          status: 'INADIMPLENTE',
          version: version ?? 1,
          occurredAt: dateOrNull(occurred),
          dueDate: dateOrNull(str(p.dueDate)),
          paidAt: null,
        },
      });
      receivableId = ins.id;
    } else {
      amountCents = amountCents ?? existing.amountCents;
      const gate = shouldApplyFinanceEvent({
        currentStatus: existing.status,
        currentOccurredAt: isoOf(existing.occurredAt),
        currentVersion: existing.version,
        incomingOccurredAt: occurred,
        incomingVersion: version,
      });
      if (!gate.apply) {
        this.logger.warn(
          JSON.stringify({ event: 'finance.sync.stale-ignored', eventId, reason: gate.reason, at: new Date().toISOString() }),
        );
        return; // já RECEBIDO: inadimplência antiga não regride
      }
      const occurredDate = dateOrNull(occurred);
      const dueDateValue = dateOrNull(str(p.dueDate));
      const upd = await tx.financeReceivable.update({
        where: { id: existing.id },
        data: {
          status: 'INADIMPLENTE',
          version: version ?? existing.version + 1,
          ...(occurredDate ? { occurredAt: occurredDate } : {}),
          ...(dueDateValue ? { dueDate: dueDateValue } : {}),
        },
      });
      receivableId = upd.id;
    }
    await this.emitOutbox(tx, 'Receivable', receivableId, 'ReceivableOverdue', {
      eventId,
      provider,
      externalId,
      invoiceId,
      amountCents,
      dueDate: str(p.dueDate) ?? null,
    });
    outbox.push('ReceivableOverdue');
  }

  // -- RefundCompleted → Payable PAGO + Transaction EXPENSE ------------------
  //
  // TODO(billing-hook): o pagamento billing deveria flipar para
  // PARTIALLY_REFUNDED (parcial) ou REFUNDED (total). Escrita cross-schema é
  // proibida (1 banco por domínio, PROJECT.md): o billing core observa
  // `RefundCompleted` pelo próprio pipeline e aplica a transição lá. Aqui
  // só classificamos e carregamos `refundClassification` no outbox.

  private async applyRefundCompleted(
    tx: Prisma.TransactionClient,
    eventId: string,
    envelope: FinanceEnvelope,
    outbox: string[],
  ): Promise<void> {
    const p = envelope.payload ?? {};
    const provider = str(p.provider) ?? 'ASAAS';
    const externalId = str(p.externalId) ?? (str(p.refundId) ? `refund:${p.refundId}` : null);
    const amountCents = num(p.amountCents);
    if (!externalId || amountCents == null) {
      this.logger.warn(JSON.stringify({ event: 'finance.sync.sem-identidade', eventId, at: new Date().toISOString() }));
      return;
    }
    const occurred = str(p.occurredAt) ?? str(p.completedAt) ?? envelope.occurredAt ?? null;
    const version = num(p.version) ?? envelope.version ?? null;
    const existing = await tx.financePayable.findFirst({ where: { provider, externalId } });
    let payableId: string;
    if (!existing) {
      const ins = await tx.financePayable.create({
        data: {
          id: randomUUID(),
          refundId: str(p.refundId) ?? null,
          paymentExternalId: str(p.paymentExternalId) ?? str(p.paymentId) ?? null,
          provider,
          externalId,
          amountCents,
          status: 'PAGO',
          version: version ?? 1,
          occurredAt: dateOrNull(occurred),
          paidAt: dateOrNull(occurred),
        },
      });
      payableId = ins.id;
    } else {
      const gate = shouldApplyFinanceEvent({
        currentStatus: existing.status,
        currentOccurredAt: isoOf(existing.occurredAt),
        currentVersion: existing.version,
        incomingOccurredAt: occurred,
        incomingVersion: version,
      });
      if (!gate.apply) {
        this.logger.warn(
          JSON.stringify({ event: 'finance.sync.stale-ignored', eventId, reason: gate.reason, at: new Date().toISOString() }),
        );
        return;
      }
      const occurredDate = dateOrNull(occurred);
      const upd = await tx.financePayable.update({
        where: { id: existing.id },
        data: {
          status: 'PAGO',
          amountCents,
          version: version ?? existing.version + 1,
          ...(occurredDate ? { occurredAt: occurredDate, paidAt: occurredDate } : {}),
        },
      });
      payableId = upd.id;
    }
    let transactionId: string;
    try {
      const txn = await tx.financeFinancialTransaction.create({
        data: {
          id: randomUUID(),
          kind: 'EXPENSE',
          amountCents,
          provider,
          externalId,
          eventId,
          receivableId: null,
          payableId,
          occurredAt: dateOrNull(occurred),
        },
      });
      transactionId = txn.id;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const dup = await tx.financeFinancialTransaction.findFirst({
        where: { OR: [{ eventId }, { provider, externalId }] },
        select: { id: true },
      });
      this.logger.warn(
        JSON.stringify({
          event: 'finance.sync.transaction-duplicate', eventId,
          transactionId: dup ? dup.id : null,
          at: new Date().toISOString(),
        }),
      );
      return;
    }
    const refundClassification = classifyRefund({
      refundAmountCents: amountCents,
      paymentAmountCents: num(p.paymentAmountCents),
      refundedTotalCents: num(p.refundedTotalCents),
    });
    await this.emitOutbox(tx, 'Payable', payableId, 'FinanceTransactionPosted', {
      eventId,
      kind: 'EXPENSE',
      provider,
      externalId,
      amountCents,
      payableId,
      transactionId,
      refundClassification,
      // Stub p/ o billing-hook (TODO acima): o billing core flipa o Payment.
      billingTodo: `Payment→${refundClassification}`,
    });
    outbox.push('FinanceTransactionPosted');
  }

  // -- SubscriptionActivated/Cancelled → invalida projeção -------------------

  private async applySubscriptionProjection(
    tx: Prisma.TransactionClient,
    eventId: string,
    envelope: FinanceEnvelope,
    type: 'SubscriptionActivated' | 'SubscriptionCancelled',
    outbox: string[],
  ): Promise<void> {
    const p = envelope.payload ?? {};
    const scope = str(p.orgId) ? `org:${p.orgId}` : 'global';
    const existing = await tx.financeProjectionSnapshot.findFirst({ where: { scope } });
    let snapshotId: string;
    if (!existing) {
      // 1 marcador por namespace, arbitrado pela PK `id` (id determinístico):
      // o UNIQUE de `scope` saiu em 20261017000000 p/ o core guardar 1
      // snapshot por período. `refDate`/`premisesHash` seguem NULL —
      // marcador não tem período — então o UNIQUE composto não colide.
      const ins = await tx.financeProjectionSnapshot.upsert({
        where: { id: projectionMarkerIdOf(scope) },
        create: {
          id: projectionMarkerIdOf(scope),
          scope,
          valid: false,
          computedAt: null,
          invalidatedAt: new Date(),
        },
        update: { valid: false, invalidatedAt: new Date() },
      });
      snapshotId = ins.id;
    } else {
      if (existing.valid === false) return; // já invalidado: sem novo evento
      const upd = await tx.financeProjectionSnapshot.update({
        where: { id: existing.id },
        data: { valid: false, invalidatedAt: new Date() },
        select: { id: true },
      });
      snapshotId = upd.id;
    }
    // Stub: o recálculo real é do reporting (TODO Fase 5+); aqui só o
    // marco de invalidação p/ audit/reporting/notifications.
    await this.emitOutbox(tx, 'Projection', snapshotId, 'ProjectionRecomputed', {
      eventId,
      scope,
      trigger: type,
      subscriptionId: str(p.subscriptionId) ?? null,
      invalidated: true,
      recompute: 'stub-reporting-TODO',
    });
    outbox.push('ProjectionRecomputed');
  }

  // -- outbox -----------------------------------------------------------------

  private async emitOutbox(
    tx: Prisma.TransactionClient,
    aggregate: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    // eventId determinístico por efeito: re-emissão do mesmo efeito
    // colide em UNIQUE(eventId) → sem duplicar (cinto + suspensório com o
    // ProcessedEvent, que já barra o replay antes).
    const outEventId = `finance:${type}:${String(payload.eventId ?? aggregateId)}`;
    await tx.financeFinanceOutboxEvent.upsert({
      where: { eventId: outEventId },
      create: {
        id: randomUUID(),
        eventId: outEventId,
        aggregate,
        aggregateId,
        type,
        payload: payload as Prisma.InputJsonValue,
      },
      update: {},
    });
  }
}
