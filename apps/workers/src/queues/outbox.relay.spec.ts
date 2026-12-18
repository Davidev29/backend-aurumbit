// Relay Outbox → fila durável lado workers: resiliência POR LINHA + continuidade
// entre domínios. node:test + ts-node (mesma convenção de `licensing.issue.spec.ts`).
// Rodar: `pnpm --filter @aurum-bit/workers exec ts-node --transpile-only src/queues/outbox.relay.spec.ts`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runOutboxRelayTick, type OutboxClaimRow, type RelayDomain } from './outbox.relay';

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

/** Fake de um domínio: store + fila durável injetados (sem banco real). */
function fakeDomain(
  domain: string,
  rows: OutboxClaimRow[],
  opts: {
    failAddFor?: (eventId: string) => boolean;
    addError?: Error;
    claimError?: Error;
    markError?: Error;
  } = {},
): {
  added: Array<{ type: string; envelope: Record<string, unknown>; jobId: string }>;
  marked: string[][];
  claims: number[];
  relay: RelayDomain;
} {
  const added: Array<{ type: string; envelope: Record<string, unknown>; jobId: string }> = [];
  const marked: string[][] = [];
  const claims: number[] = [];
  const relay: RelayDomain = {
    domain,
    store: {
      claim: async (limit) => {
        claims.push(limit);
        if (opts.claimError) throw opts.claimError;
        return rows;
      },
      markPublished: async (ids) => {
        if (opts.markError) throw opts.markError;
        marked.push(ids);
        return ids.length;
      },
    },
    queue: {
      add: async (type, envelope, o) => {
        if (opts.failAddFor?.(o.jobId)) throw opts.addError ?? new Error('queue.add falhou');
        added.push({ type, envelope, jobId: o.jobId });
        return { id: o.jobId };
      },
    },
  };
  return { added, marked, claims, relay };
}

describe('runOutboxRelayTick (resiliência por linha)', () => {
  it('drena o domínio com jobId=eventId, envelope atual e marca só publicados', async () => {
    const { added, marked, claims, relay } = fakeDomain('billing', [claimRow('evt-1'), claimRow('evt-2')]);

    const out = await runOutboxRelayTick([relay]);

    // Shape do caminho de sucesso INALTERADO (sem `failedEventIds`).
    assert.deepEqual(out, { domains: 1, claimed: 2, published: 2 });
    assert.deepEqual(
      added.map((a) => a.jobId),
      ['evt-1', 'evt-2'],
    );
    assert.equal(added[0].type, 'billing.payment.confirmed.v1');
    assert.deepEqual(added[0].envelope, {
      eventId: 'evt-1',
      topic: 'billing.payment.confirmed.v1',
      version: 1,
      occurredAt: '2026-10-10T00:00:00.000Z',
      payload: { eventId: 'evt-1' },
    });
    assert.deepEqual(claims, [100]);
    assert.deepEqual(marked, [['evt-1', 'evt-2']]);
  });

  it('linha que lança no queue.add não aborta o domínio nem é marcada (fica p/ o próximo tick)', async () => {
    const { added, marked, relay } = fakeDomain(
      'billing',
      [claimRow('evt-1'), claimRow('evt-2'), claimRow('evt-3')],
      { failAddFor: (id) => id === 'evt-2', addError: new Error('jobId inválido') },
    );

    const out = await runOutboxRelayTick([relay]);

    assert.deepEqual(out, {
      domains: 1,
      claimed: 3,
      published: 2,
      failedEventIds: ['evt-2'],
    });
    assert.deepEqual(
      added.map((a) => a.jobId),
      ['evt-1', 'evt-3'],
    ); // evt-3 veio depois da falha
    assert.deepEqual(marked, [['evt-1', 'evt-3']]); // evt-2 NÃO marcada
  });

  it('falha em um domínio não impede o processamento do domínio seguinte', async () => {
    const d1 = fakeDomain('billing', [claimRow('evt-bad'), claimRow('evt-ok')], {
      failAddFor: (id) => id === 'evt-bad',
    });
    const d2 = fakeDomain('finance', [claimRow('evt-fin')]);

    const out = await runOutboxRelayTick([d1.relay, d2.relay]);

    assert.deepEqual(out, {
      domains: 2,
      claimed: 3,
      published: 2,
      failedEventIds: ['evt-bad'],
    });
    // Domínio 1 publicou o que pôde...
    assert.deepEqual(
      d1.added.map((a) => a.jobId),
      ['evt-ok'],
    );
    assert.deepEqual(d1.marked, [['evt-ok']]);
    // ...e o domínio seguinte drenou inteiro.
    assert.deepEqual(
      d2.added.map((a) => a.jobId),
      ['evt-fin'],
    );
    assert.deepEqual(d2.marked, [['evt-fin']]);
  });

  it('falha no mark published propaga (replay dedupe no próximo tick)', async () => {
    const { added, relay } = fakeDomain('billing', [claimRow('evt-1')], {
      markError: new Error('banco fora'),
    });

    await assert.rejects(() => runOutboxRelayTick([relay]), /banco fora/);
    assert.deepEqual(
      added.map((a) => a.jobId),
      ['evt-1'],
    ); // enfileirado antes do mark
  });

  it('falha no claim propaga — infra indisponível retenta no próximo tick', async () => {
    const { relay } = fakeDomain('billing', [], { claimError: new Error('banco fora') });

    await assert.rejects(() => runOutboxRelayTick([relay]), /banco fora/);
  });

  it('sem domínios/linhas: zeros, sem mark e sem lista de falhas', async () => {
    const empty = fakeDomain('audit', []);

    const out = await runOutboxRelayTick([empty.relay]);

    assert.deepEqual(out, { domains: 1, claimed: 0, published: 0 });
    assert.deepEqual(empty.marked, []);
    assert.deepEqual(empty.added, []);
  });

  it('respeita limite customizado por domínio', async () => {
    const { claims, relay } = fakeDomain('billing', [claimRow('evt-1')]);

    await runOutboxRelayTick([relay], { limit: 7 });

    assert.deepEqual(claims, [7]);
  });
});
