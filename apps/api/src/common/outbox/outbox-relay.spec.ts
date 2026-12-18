// Relay Outbox → fila durável (Fase 4): resiliência POR LINHA + invariantes do claim.
// Sem banco: `RelayOutboxStore`/`RelayQueue` são fakes injetados (o runtime usa
// `prismaOutboxStore` + a fila SQLite).
import {
  OUTBOX_RELAY_BATCH,
  type OutboxClaimRow,
  type RelayOutboxStore,
  relayJobId,
  relayOutboxBatch,
} from './outbox-relay';

function claimRow(eventId: string, over: Partial<OutboxClaimRow> = {}): OutboxClaimRow {
  return {
    eventId,
    aggregate: 'payment',
    aggregateId: `agg-${eventId}`,
    type: 'billing.payment.confirmed.v1',
    payload: { eventId },
    occurredAt: '2026-10-10T00:00:00.000Z',
    ...over,
  };
}

/** Fake do store: claim devolve o lote; markPublished registra os ids. */
function fakeStore(rows: OutboxClaimRow[], opts: { claimError?: Error; markError?: Error } = {}) {
  const claims: number[] = [];
  const marked: string[][] = [];
  const store: RelayOutboxStore = {
    claim: async (limit) => {
      claims.push(limit);
      if (opts.claimError) throw opts.claimError;
      return rows;
    },
    markPublished: async (eventIds) => {
      if (opts.markError) throw opts.markError;
      marked.push(eventIds);
      return eventIds.length;
    },
  };
  return { claims, marked, store };
}

/** Fake da fila: `failFor` simula jobId/payload problemático ou fila fora. */
function fakeQueue(opts: { failFor?: (eventId: string) => boolean; error?: Error } = {}) {
  const added: Array<{ type: string; envelope: Record<string, unknown>; jobId: string }> = [];
  return {
    added,
    queue: {
      add: async (type: string, envelope: Record<string, unknown>, o: { jobId: string }) => {
        if (opts.failFor?.(o.jobId)) throw opts.error ?? new Error('queue.add falhou');
        added.push({ type, envelope, jobId: o.jobId });
        return { id: o.jobId };
      },
    },
  };
}

describe('relayOutboxBatch (resiliência por linha)', () => {
  it('publica tudo com jobId=eventId, envelope atual e marca só publicados', async () => {
    const rows = [claimRow('evt-1'), claimRow('evt-2', { correlationId: 'corr-2' })];
    const { claims, marked, store } = fakeStore(rows);
    const { added, queue } = fakeQueue();

    const out = await relayOutboxBatch(store, queue);

    // Shape do caminho de sucesso INALTERADO (sem `failedEventIds`).
    expect(out).toEqual({ claimed: 2, published: 2, eventIds: ['evt-1', 'evt-2'] });
    expect(added.map((a) => a.jobId)).toEqual(['evt-1', 'evt-2']);
    expect(added[0].jobId).toBe(relayJobId('evt-1'));
    expect(added[0].type).toBe('billing.payment.confirmed.v1');
    expect(added[0].envelope).toEqual({
      eventId: 'evt-1',
      topic: 'billing.payment.confirmed.v1',
      version: 1,
      occurredAt: '2026-10-10T00:00:00.000Z',
      payload: { eventId: 'evt-1' },
    });
    // Fase 6: correlação propagada quando a linha carrega.
    expect(added[1].envelope).toEqual({
      eventId: 'evt-2',
      topic: 'billing.payment.confirmed.v1',
      version: 1,
      occurredAt: '2026-10-10T00:00:00.000Z',
      correlationId: 'corr-2',
      payload: { eventId: 'evt-2' },
    });
    // Claim em lote (100) + mark só com publicados.
    expect(claims).toEqual([OUTBOX_RELAY_BATCH]);
    expect(marked).toEqual([['evt-1', 'evt-2']]);
  });

  it('linha que lança no queue.add não aborta o tick nem é marcada (fica p/ o próximo)', async () => {
    const rows = [claimRow('evt-1'), claimRow('evt-2'), claimRow('evt-3')];
    const { marked, store } = fakeStore(rows);
    const { added, queue } = fakeQueue({
      failFor: (id) => id === 'evt-2',
      error: new Error('jobId inválido'),
    });

    const out = await relayOutboxBatch(store, queue);

    expect(out.claimed).toBe(3);
    expect(out.published).toBe(2);
    expect(out.eventIds).toEqual(['evt-1', 'evt-3']);
    expect(out.failedEventIds).toEqual(['evt-2']);
    expect(added.map((a) => a.jobId)).toEqual(['evt-1', 'evt-3']); // evt-3 veio depois da falha
    expect(marked).toEqual([['evt-1', 'evt-3']]); // evt-2 NÃO marcada
  });

  it('todas as linhas falham: tick não lança, nada é marcado e falhas são reportadas', async () => {
    const rows = [claimRow('evt-1'), claimRow('evt-2')];
    const { marked, store } = fakeStore(rows);
    const { added, queue } = fakeQueue({ failFor: () => true });

    const out = await relayOutboxBatch(store, queue);

    expect(out).toEqual({
      claimed: 2,
      published: 0,
      eventIds: [],
      failedEventIds: ['evt-1', 'evt-2'],
    });
    expect(added).toEqual([]);
    expect(marked).toEqual([]);
  });

  it('falha no mark published propaga (replay dedupe no próximo tick)', async () => {
    const { store } = fakeStore([claimRow('evt-1')], { markError: new Error('banco fora') });
    const { added, queue } = fakeQueue();

    await expect(relayOutboxBatch(store, queue)).rejects.toThrow('banco fora');
    expect(added.map((a) => a.jobId)).toEqual(['evt-1']); // enfileirado antes do mark
  });

  it('falha no claim propaga — infra indisponível retenta no próximo tick', async () => {
    const { store } = fakeStore([], { claimError: new Error('banco fora') });
    const { queue } = fakeQueue();

    await expect(relayOutboxBatch(store, queue)).rejects.toThrow('banco fora');
  });

  it('lote vazio: sem mark, zeros e sem lista de falhas', async () => {
    const { claims, marked, store } = fakeStore([]);
    const { queue } = fakeQueue();

    const out = await relayOutboxBatch(store, queue);

    expect(out).toEqual({ claimed: 0, published: 0, eventIds: [] });
    expect(claims).toEqual([OUTBOX_RELAY_BATCH]);
    expect(marked).toEqual([]);
  });

  it('respeita limite customizado', async () => {
    const { claims, store } = fakeStore([claimRow('evt-1')]);
    const { queue } = fakeQueue();

    await relayOutboxBatch(store, queue, { limit: 7 });

    expect(claims).toEqual([7]);
  });
});
