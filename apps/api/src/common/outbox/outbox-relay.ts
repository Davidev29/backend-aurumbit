// Relay Outbox → fila durável por domínio (Fase 4, PROJECT.md §5).
// Porta de leitura + fila injetáveis:
// - `RelayOutboxStore` lê um lote de eventos não publicados e marca publicados
//   (implementado com Prisma em `prismaOutboxStore`).
// - `RelayQueue` enfileira com `jobId = eventId` (dedupe da fila).
//
// Convenções:
// - Publicação: `queue.add(type, envelope, { jobId: eventId })`.
// - Marca `published = true` SÓ após enfileirar (crash antes = republica; o
//   consumidor idempotente descarta o replay).
// - Resiliência POR LINHA: `queue.add` que lança NÃO aborta o tick; a linha fica
//   `published = false` (o próximo tick retenta) e sai em `failedEventIds`.
// - O claim não trava linhas (SQLite não tem `FOR UPDATE SKIP LOCKED`): dois
//   relays podem ler o mesmo evento, mas `jobId = eventId` torna a
//   republicação idempotente.
// - Purge 30d é feito pela retenção (`retention.outbox-purge`).

import type { PrismaClient } from '@prisma/client';

export interface OutboxClaimRow {
  eventId: string;
  aggregate: string;
  aggregateId: string;
  type: string;
  payload: unknown;
  occurredAt: string;
  /** Fase 6 (opcional, aditivo): correlação Outbox→fila (REQUIREMENTS §4). */
  correlationId?: string;
}

/** Porta de UMA outbox persistida (implementada por `prismaOutboxStore`). */
export interface RelayOutboxStore {
  claim(limit: number): Promise<OutboxClaimRow[]>;
  markPublished(eventIds: string[]): Promise<number>;
}

export interface RelayQueue {
  add(type: string, envelope: Record<string, unknown>, opts: { jobId: string }): Promise<unknown>;
}

export const OUTBOX_RELAY_BATCH = 100;

/** Models de outbox do schema único (mesma forma em todos os domínios). */
export const OUTBOX_RELAY_MODELS = [
  'authOutboxEvent',
  'customersOutboxEvent',
  'productsOutboxEvent',
  'accessOutboxEvent',
  'licensingOutboxEvent',
  'billingOutboxEvent',
  'financeFinanceOutboxEvent',
] as const;

export type OutboxModelName = (typeof OUTBOX_RELAY_MODELS)[number] | 'financeFinanceOutbox';

/** Domínios com outbox própria no schema único. */
export const OUTBOX_RELAY_DOMAINS = [
  'auth',
  'customers',
  'products',
  'access',
  'licensing',
  'billing',
  'finance',
] as const;

interface OutboxDelegate {
  findMany(args: {
    where: { published: boolean };
    orderBy: { occurredAt: 'asc' };
    take: number;
    select: {
      eventId: true;
      aggregate: true;
      aggregateId: true;
      type: true;
      payload: true;
      occurredAt: true;
    };
  }): Promise<
    Array<{
      eventId: string;
      aggregate: string;
      aggregateId: string;
      type: string;
      payload: unknown;
      occurredAt: Date;
    }>
  >;
  updateMany(args: {
    where: { eventId: { in: string[] } };
    data: { published: boolean };
  }): Promise<{ count: number }>;
}

/**
 * Store Prisma para UMA outbox. `claim` lê o lote mais antigo primeiro; a
 * exclusão mútua entre relays vem da dedupe da fila (`jobId = eventId`), não de
 * lock de linha. `markPublished` só é chamado após o enqueue bem-sucedido.
 */
export function prismaOutboxStore(db: PrismaClient, model: OutboxModelName): RelayOutboxStore {
  const delegate = (db as unknown as Record<OutboxModelName, OutboxDelegate>)[model];
  return {
    async claim(limit) {
      const rows = await delegate.findMany({
        where: { published: false },
        orderBy: { occurredAt: 'asc' },
        take: limit,
        select: { eventId: true, aggregate: true, aggregateId: true, type: true, payload: true, occurredAt: true },
      });
      return rows.map((r) => ({ ...r, occurredAt: r.occurredAt.toISOString() }));
    },
    async markPublished(eventIds) {
      if (eventIds.length === 0) return 0;
      const out = await delegate.updateMany({ where: { eventId: { in: eventIds } }, data: { published: true } });
      return out.count;
    },
  };
}

export function envelopeOf(row: OutboxClaimRow): Record<string, unknown> {
  return {
    eventId: row.eventId,
    topic: row.type,
    version: 1,
    occurredAt: row.occurredAt,
    // Fase 6: propaga correlação quando a linha a carrega.
    ...(typeof row.correlationId === 'string' && row.correlationId.length > 0
      ? { correlationId: row.correlationId }
      : {}),
    payload: row.payload ?? {},
  };
}

/** jobId da fila p/ evento: sempre o eventId (PROJECT.md §5). */
export function relayJobId(eventId: string): string {
  return eventId;
}

export interface OutboxRelayResult {
  claimed: number;
  published: number;
  eventIds: string[];
  /**
   * eventIds que falharam no `queue.add` deste tick (ficam `published = false`
   * p/ o próximo tick). Presente SÓ quando há falha, p/ preservar o shape do
   * caminho de sucesso (consumidores comparam o objeto exato — ex.
   * `billing-transitions.spec.ts`).
   */
  failedEventIds?: string[];
}

export async function relayOutboxBatch(
  store: RelayOutboxStore,
  queue: RelayQueue,
  opts: { limit?: number } = {},
): Promise<OutboxRelayResult> {
  const limit = opts.limit ?? OUTBOX_RELAY_BATCH;
  const rows = await store.claim(limit);
  const claimed = rows.length;
  const eventIds: string[] = [];
  const failedEventIds: string[] = [];
  for (const row of rows) {
    const eventId = String(row.eventId);
    try {
      await queue.add(String(row.type), envelopeOf(row), { jobId: relayJobId(eventId) });
      eventIds.push(eventId);
    } catch {
      failedEventIds.push(eventId);
    }
  }
  if (eventIds.length > 0) await store.markPublished(eventIds);
  return {
    claimed,
    published: eventIds.length,
    eventIds,
    ...(failedEventIds.length > 0 ? { failedEventIds } : {}),
  };
}
