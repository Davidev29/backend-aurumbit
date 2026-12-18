// Relay Outbox → fila durável por domínio, lado workers (Fase 4, PROJECT.md §5).
// A lógica canônica vive na API (`apps/api/src/common/outbox/outbox-relay.ts`);
// este módulo duplica SÓ o mínimo para o ticker não importar código da API
// (pacotes separados). Manter os dois em sincronia:
// - claim do lote não publicado (mais antigo primeiro);
// - `jobId = eventId` (dedupe da fila);
// - marca `published` só após enfileirar;
// - resiliência POR LINHA: `queue.add` que lança fica `published = false`, NÃO
//   aborta linhas/domínios seguintes e sai em `failedEventIds`.
// O claim não trava linhas (SQLite não tem SKIP LOCKED): a dedupe por jobId
// torna a republicação idempotente.

import type { PrismaClient } from '@prisma/client';

export const OUTBOX_RELAY_BATCH = 100;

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

export interface OutboxClaimRow {
  eventId: string;
  aggregate: string;
  aggregateId: string;
  type: string;
  payload: unknown;
  occurredAt: string;
}

export interface RelayOutboxStore {
  claim(limit: number): Promise<OutboxClaimRow[]>;
  markPublished(eventIds: string[]): Promise<number>;
}

export interface RelayQueue {
  add(type: string, envelope: Record<string, unknown>, opts: { jobId: string }): Promise<unknown>;
}

export interface RelayDomain {
  domain: string;
  store: RelayOutboxStore;
  queue: RelayQueue;
}

export interface OutboxRelayTickResult {
  domains: number;
  claimed: number;
  published: number;
  /**
   * eventIds que falharam no `queue.add` deste tick (ficam `published = false`
   * p/ o próximo tick). Presente SÓ quando há falha, p/ preservar o shape do
   * caminho de sucesso.
   */
  failedEventIds?: string[];
}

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

/** Tick do relay: drena cada domínio (claim → publica jobId=eventId → marca). */
export async function runOutboxRelayTick(
  domains: RelayDomain[],
  opts: { limit?: number } = {},
): Promise<OutboxRelayTickResult> {
  const limit = opts.limit ?? OUTBOX_RELAY_BATCH;
  let claimed = 0;
  let published = 0;
  const failedEventIds: string[] = [];
  for (const d of domains) {
    const rows = await d.store.claim(limit);
    claimed += rows.length;
    const ids: string[] = [];
    for (const row of rows) {
      const eventId = String(row.eventId);
      try {
        await d.queue.add(
          String(row.type),
          {
            eventId: row.eventId,
            topic: row.type,
            version: 1,
            occurredAt: row.occurredAt,
            payload: row.payload ?? {},
          },
          { jobId: eventId },
        );
        ids.push(eventId);
      } catch {
        // Linha ruim não aborta as linhas/domínios seguintes nem é marcada como
        // publicada: fica p/ o próximo tick (jobId=eventId → dedupe da fila).
        failedEventIds.push(eventId);
      }
    }
    if (ids.length > 0) {
      await d.store.markPublished(ids);
      published += ids.length;
    }
  }
  return {
    domains: domains.length,
    claimed,
    published,
    ...(failedEventIds.length > 0 ? { failedEventIds } : {}),
  };
}
