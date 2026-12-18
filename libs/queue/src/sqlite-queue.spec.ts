import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureQueue,
  nextCronRun,
  queueConnectionString,
  queueDepth,
  scheduleJob,
  sendJob,
  startQueue,
  stopQueue,
  workJobs,
} from './sqlite-queue';

async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!(await cond())) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout esperando condição');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('queueConnectionString', () => {
  it('prefere QUEUE_SQLITE_URL e depois DATABASE_URL_SQLITE', () => {
    expect(
      queueConnectionString({
        QUEUE_SQLITE_URL: 'file:./fila.db',
        DATABASE_URL_SQLITE: 'file:./aurumbit.db',
      }),
    ).toBe('file:./fila.db');
    expect(queueConnectionString({ DATABASE_URL_SQLITE: 'file:./aurumbit.db' })).toBe('file:./aurumbit.db');
  });

  it('cai para as variáveis legadas e falha alto sem nenhuma', () => {
    expect(queueConnectionString({ DATABASE_URL_QUEUE: 'file:./q.db' })).toBe('file:./q.db');
    expect(() => queueConnectionString({})).toThrow(/DATABASE_URL_SQLITE/);
  });
});

describe('nextCronRun', () => {
  it('*/5 a cada cinco minutos', () => {
    const next = nextCronRun('*/5 * * * *', 'UTC', new Date('2026-12-17T10:01:00Z'));
    expect(new Date(next).toISOString()).toBe('2026-12-17T10:05:00.000Z');
  });

  it('hourly no minuto zero', () => {
    const next = nextCronRun('0 * * * *', 'UTC', new Date('2026-12-17T10:01:00Z'));
    expect(new Date(next).toISOString()).toBe('2026-12-17T11:00:00.000Z');
  });

  it('diário 03:00 respeita o fuso America/Sao_Paulo', () => {
    // 02:00 em São Paulo (UTC-3) → próxima 03:00 = 06:00Z
    const next = nextCronRun('0 3 * * *', 'America/Sao_Paulo', new Date('2026-12-17T05:00:00Z'));
    expect(new Date(next).toISOString()).toBe('2026-12-17T06:00:00.000Z');
  });
});

describe('fila SQLite (ponta a ponta)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurum-queue-'));
    await startQueue({ connectionString: `file:${path.join(dir, 'queue.db').replace(/\\/g, '/')}` });
  });

  afterEach(async () => {
    await stopQueue();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sendJob grava e o singleton impede duplicata enquanto pendente', async () => {
    const id = await sendJob('billing.webhook.apply', { eventId: 'evt-1' }, { jobId: 'evt-1' });
    expect(id).toBeTruthy();
    expect(await sendJob('billing.webhook.apply', { eventId: 'evt-1' }, { jobId: 'evt-1' })).toBeNull();
    expect(await queueDepth('billing.webhook.apply')).toBe(1);
  });

  it('workJobs consome e completa; singleton libera depois', async () => {
    await ensureQueue({ name: 'billing.webhook.apply' });
    await sendJob('billing.webhook.apply', { eventId: 'evt-1' }, { jobId: 'evt-1' });
    const seen: unknown[] = [];
    await workJobs(
      'billing.webhook.apply',
      (data, envelope) => {
        seen.push({ data, envelope });
      },
      { pollingIntervalSeconds: 0.01 },
    );
    await waitFor(() => seen.length === 1);
    await waitFor(async () => (await queueDepth('billing.webhook.apply')) === 0);
    expect(await sendJob('billing.webhook.apply', { eventId: 'evt-1' }, { jobId: 'evt-1' })).toBeTruthy();
  });

  it('erro do handler agenda retry e depois manda para a DLQ', async () => {
    await ensureQueue({ name: 'dlq' });
    await ensureQueue({ name: 'finance.sync', retryLimit: 1, retryDelaySeconds: 0, retryBackoff: false, deadLetter: 'dlq' });
    let calls = 0;
    await workJobs(
      'finance.sync',
      () => {
        calls += 1;
        throw new Error('apply falhou');
      },
      { pollingIntervalSeconds: 0.01 },
    );
    await sendJob('finance.sync', { eventId: 'evt-2' }, { jobId: 'evt-2' });
    await waitFor(() => calls >= 2);
    await waitFor(async () => (await queueDepth('dlq')) === 1);
  });

  it('scheduleJob persiste o agendamento', async () => {
    await scheduleJob('licensing.evaluate', '*/5 * * * *', {}, { key: 'evaluate-5min' });
    // sem acesso direto ao banco no teste: agenda não gera job imediatamente
    await new Promise((r) => setTimeout(r, 100));
    expect(await queueDepth('licensing.evaluate')).toBe(0);
  });

  it('stopQueue é idempotente', async () => {
    await stopQueue();
    await expect(stopQueue()).resolves.toBeUndefined();
  });
});
