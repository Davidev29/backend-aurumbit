import { describe, expect, it, vi } from 'vitest';
import type { PgBoss } from 'pg-boss';
import {
  __setQueueForTests,
  ensureQueue,
  queueConnectionString,
  sendJob,
  stopQueue,
  workJobs,
  type QueueLogger,
} from './pg-queue';

function fakeBoss(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    createQueue: vi.fn(async () => undefined),
    send: vi.fn(async () => 'job-1'),
    work: vi.fn(async () => 'worker-1'),
    schedule: vi.fn(async () => undefined),
    getQueueStats: vi.fn(async () => [{ queuedCount: 2, activeCount: 1, failedCount: 0 }]),
    stop: vi.fn(async () => undefined),
    on: vi.fn(),
    ...overrides,
  } as unknown as PgBoss;
}

function captureLogger(): QueueLogger & { errors: Array<[string, Record<string, unknown> | undefined]> } {
  const errors: Array<[string, Record<string, unknown> | undefined]> = [];
  return {
    errors,
    info: () => undefined,
    warn: () => undefined,
    error: (message, meta) => {
      errors.push([message, meta]);
    },
  };
}

describe('queueConnectionString', () => {
  it('prefere DATABASE_URL_QUEUE', () => {
    expect(
      queueConnectionString({ DATABASE_URL_QUEUE: 'postgres://queue', DATABASE_URL: 'postgres://auth' }),
    ).toBe('postgres://queue');
  });

  it('cai para DATABASE_URL', () => {
    expect(queueConnectionString({ DATABASE_URL: 'postgres://auth' })).toBe('postgres://auth');
  });

  it('sem nenhuma: falha alto (fail-fast)', () => {
    expect(() => queueConnectionString({})).toThrow(/DATABASE_URL_QUEUE/);
  });
});

describe('sendJob', () => {
  it('envia com singletonKey=jobId (idempotência)', async () => {
    const boss = fakeBoss();
    __setQueueForTests(boss);
    await sendJob('billing.webhook.apply', { eventId: 'evt-1' }, { jobId: 'evt-1' });
    expect(boss.createQueue).toHaveBeenCalledWith('billing.webhook.apply', expect.anything());
    expect(boss.send).toHaveBeenCalledWith('billing.webhook.apply', { eventId: 'evt-1' }, {
      singletonKey: 'evt-1',
      startAfter: undefined,
    });
  });

  it('falha do banco NUNCA propaga (ack preservado) e loga', async () => {
    const logger = captureLogger();
    __setQueueForTests(fakeBoss({ send: vi.fn(async () => Promise.reject(new Error('pg down'))) }), logger);
    await expect(sendJob('finance.sync', { eventId: 'evt-2' })).resolves.toBeNull();
    expect(logger.errors[0][0]).toBe('queue.send.failed');
    expect(logger.errors[0][1]).toMatchObject({ queue: 'finance.sync' });
  });
});

describe('ensureQueue', () => {
  it('repassa retry/DLQ e só cria uma vez por nome', async () => {
    const boss = fakeBoss();
    __setQueueForTests(boss);
    await ensureQueue({ name: 'billing.dlq', retryLimit: 3, deadLetter: 'audit.dlq' });
    await ensureQueue({ name: 'billing.dlq', retryLimit: 3, deadLetter: 'audit.dlq' });
    expect(boss.createQueue).toHaveBeenCalledTimes(1);
    expect(boss.createQueue).toHaveBeenCalledWith('billing.dlq', {
      retryLimit: 3,
      retryDelay: undefined,
      retryBackoff: undefined,
      expireInSeconds: undefined,
      deadLetter: 'audit.dlq',
    });
  });
});

describe('workJobs', () => {
  it('mapeia o lote para 1 handler por job com envelope', async () => {
    let handlerFn: ((jobs: Array<{ id: string; name: string; data: unknown; retryCount: number }>) => Promise<unknown>) | null = null;
    const boss = fakeBoss({
      work: vi.fn(async (_name: string, _opts: unknown, fn: typeof handlerFn) => {
        handlerFn = fn;
        return 'worker-1';
      }),
    });
    __setQueueForTests(boss);
    const seen: unknown[] = [];
    await workJobs('licensing.sync', (data, envelope) => {
      seen.push({ data, envelope });
    });
    const out = await handlerFn!([{ id: 'j1', name: 'licensing.sync', data: { eventId: 'e1' }, retryCount: 2 }]);
    expect(out).toBeUndefined();
    expect(seen).toEqual([
      { data: { eventId: 'e1' }, envelope: { id: 'j1', name: 'licensing.sync', retryCount: 2 } },
    ]);
  });

  it('erro do handler propaga (pg-boss agenda retry)', async () => {
    let handlerFn: ((jobs: Array<{ id: string; name: string; data: unknown; retryCount: number }>) => Promise<unknown>) | null = null;
    const boss = fakeBoss({
      work: vi.fn(async (_name: string, _opts: unknown, fn: typeof handlerFn) => {
        handlerFn = fn;
        return 'worker-1';
      }),
    });
    __setQueueForTests(boss);
    await workJobs('billing.webhook.apply', () => {
      throw new Error('apply falhou');
    });
    await expect(
      handlerFn!([{ id: 'j2', name: 'billing.webhook.apply', data: {}, retryCount: 0 }]),
    ).rejects.toThrow('apply falhou');
  });
});

describe('stopQueue', () => {
  it('para a instância e limpa o singleton', async () => {
    const boss = fakeBoss();
    __setQueueForTests(boss);
    await stopQueue();
    expect(boss.stop).toHaveBeenCalledTimes(1);
  });
});
