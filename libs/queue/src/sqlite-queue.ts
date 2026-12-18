/**
 * Fila durável em SQLite (`node:sqlite`).
 *
 * Garantias do contrato:
 * - Produtor NUNCA derruba o request: `sendJob` captura a falha, loga e
 *   devolve `null` (o ack do webhook não depende da fila; a reconciliação
 *   cobre o gap).
 * - Consumidor propaga o erro: o handler que lança volta o job para retry
 *   (backoff exponencial) até o `retryLimit`; depois vai para a DLQ.
 * - Idempotência: `jobId` vira `singleton_key` (mesmo evento não duplica
 *   enquanto o job está pendente/ativo; os handlers também são idempotentes
 *   por eventId).
 * - Dependência única: o mesmo arquivo SQLite do resto do sistema.
 *
 * Concorrência: SQLite serializa escritores. O claim usa `BEGIN IMMEDIATE`
 * (uma transação curta) e nunca segura a transação durante o handler.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface QueueLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const silentLogger: QueueLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };
let logger: QueueLogger = silentLogger;

export interface QueueStartOptions {
  /** Caminho do arquivo SQLite (`file:./aurumbit.db` ou caminho absoluto). */
  connectionString: string;
  logger?: QueueLogger;
}

export interface QueueDefinition {
  name: string;
  retryLimit?: number;
  /** Delay base do retry, em segundos. */
  retryDelaySeconds?: number;
  /** Backoff exponencial (default true). */
  retryBackoff?: boolean;
  /** Segundos até o job ativo ser considerado órfão (default 900). */
  expireInSeconds?: number;
  /** Fila que recebe o job quando o retry esgota. */
  deadLetter?: string;
}

export interface JobSendOptions {
  /** Dedupe/idempotência: vira `singleton_key`. */
  jobId?: string;
  /** Atraso inicial em segundos. */
  startAfterSeconds?: number;
}

export interface JobEnvelope {
  id: string;
  name: string;
  /** Quantas vezes este job já foi retentado. */
  retryCount: number;
}

export type JobHandler<T = Record<string, unknown>> = (
  data: T,
  envelope: JobEnvelope,
) => Promise<unknown> | unknown;

export interface WorkOptions {
  batchSize?: number;
  pollingIntervalSeconds?: number;
  /** Workers concorrentes desta fila neste processo. */
  localConcurrency?: number;
}

export interface ScheduleOptions {
  key?: string;
  tz?: string;
}

interface PolicyRow {
  retry_limit: number;
  retry_delay: number;
  retry_backoff: number;
  expire_in: number;
  dead_letter: string | null;
}

interface ClaimedJob {
  id: string;
  name: string;
  data: string;
  retry_count: number;
  retry_limit: number;
  retry_delay: number;
  retry_backoff: number;
  dead_letter: string | null;
  expire_in: number;
}

interface WorkerState {
  stopped: boolean;
  timer: NodeJS.Timeout | null;
  wake: (() => void) | null;
}

let db: DatabaseSync | null = null;
let starting: Promise<DatabaseSync> | null = null;
const ensuredQueues = new Set<string>();
const workers = new Set<WorkerState>();
let schedulerTimer: NodeJS.Timeout | null = null;

const TABLES = `
CREATE TABLE IF NOT EXISTS queue_queues (
  name TEXT PRIMARY KEY,
  retry_limit INTEGER,
  retry_delay INTEGER,
  retry_backoff INTEGER,
  expire_in INTEGER,
  dead_letter TEXT
);
CREATE TABLE IF NOT EXISTS queue_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'created',
  retry_count INTEGER NOT NULL DEFAULT 0,
  retry_limit INTEGER NOT NULL DEFAULT 5,
  retry_delay INTEGER NOT NULL DEFAULT 2,
  retry_backoff INTEGER NOT NULL DEFAULT 1,
  dead_letter TEXT,
  singleton_key TEXT,
  start_after INTEGER NOT NULL DEFAULT 0,
  created_on INTEGER NOT NULL,
  started_on INTEGER,
  completed_on INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS queue_jobs_poll ON queue_jobs(name, state, start_after, created_on);
CREATE UNIQUE INDEX IF NOT EXISTS queue_jobs_singleton
  ON queue_jobs(name, singleton_key)
  WHERE singleton_key IS NOT NULL AND state IN ('created', 'active');
CREATE TABLE IF NOT EXISTS queue_schedules (
  name TEXT NOT NULL,
  schedule_key TEXT NOT NULL DEFAULT '',
  cron TEXT NOT NULL,
  data TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'UTC',
  next_run INTEGER NOT NULL,
  PRIMARY KEY (name, schedule_key)
);
`;

/** Sobe a árvore até a raiz do monorepo (fallback: cwd). */
function workspaceRoot(start: string): string {
  let dir = path.resolve(start);
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/**
 * Resolve o arquivo do banco. Caminhos relativos seguem a convenção do repo:
 * `<raiz>/prisma/sqlite/<nome>` (o mesmo arquivo que o Prisma usa, já que o
 * schema vive em prisma/sqlite). URLs `postgres://` são recusadas.
 */
export function resolveQueueDbFile(connectionString: string): string {
  if (/^(postgres|postgresql):\/\//i.test(connectionString)) {
    throw new Error(
      'A fila é SQLite: defina DATABASE_URL_SQLITE="file:./aurumbit.db".',
    );
  }
  const raw = connectionString.startsWith('file:') ? connectionString.slice('file:'.length) : connectionString;
  if (raw.startsWith(':')) return raw; // :memory:
  if (path.isAbsolute(raw)) return raw;
  return path.resolve(workspaceRoot(process.cwd()), 'prisma', 'sqlite', raw);
}

/** URL da fila: `QUEUE_SQLITE_URL` > `DATABASE_URL_SQLITE` > fallback (`DATABASE_URL_QUEUE`/`DATABASE_URL`). */
export function queueConnectionString(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.QUEUE_SQLITE_URL ?? env.DATABASE_URL_SQLITE ?? env.DATABASE_URL_QUEUE ?? env.DATABASE_URL;
  if (!url || url.trim() === '') {
    throw new Error('DATABASE_URL_SQLITE (ou QUEUE_SQLITE_URL) é obrigatório para a fila SQLite');
  }
  return url;
}

function openDatabase(connectionString: string): DatabaseSync {
  const file = resolveQueueDbFile(connectionString);
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec('PRAGMA busy_timeout = 5000');
  database.prepare('PRAGMA journal_mode = WAL').get();
  database.exec('PRAGMA foreign_keys = ON');
  database.exec(TABLES);
  return database;
}

async function createQueue(options: QueueStartOptions): Promise<DatabaseSync> {
  if (options.logger) logger = options.logger;
  const database = openDatabase(options.connectionString);
  logger.info('queue.ready', { driver: 'sqlite' });
  return database;
}

/** Start idempotente (singleton por processo). */
export async function startQueue(options: QueueStartOptions): Promise<DatabaseSync> {
  if (db) return db;
  if (starting) return starting;
  starting = createQueue(options);
  try {
    db = await starting;
    return db;
  } finally {
    starting = null;
  }
}

/** Start lazy a partir do ambiente (usado por produtores). */
export async function getQueue(): Promise<DatabaseSync> {
  if (db) return db;
  return startQueue({ connectionString: queueConnectionString() });
}

/** Encerra fila e workers (shutdown gracioso). Idempotente. */
export async function stopQueue(): Promise<void> {
  for (const w of workers) {
    w.stopped = true;
    if (w.timer) clearTimeout(w.timer);
    w.wake?.();
  }
  workers.clear();
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  ensuredQueues.clear();
  const current = db;
  db = null;
  starting = null;
  if (current) {
    current.close();
    logger.info('queue.stopped');
  }
}

function policyOf(database: DatabaseSync, name: string): PolicyRow {
  const row = database.prepare('SELECT * FROM queue_queues WHERE name = ?').get(name) as PolicyRow | undefined;
  return {
    retry_limit: row?.retry_limit ?? 5,
    retry_delay: row?.retry_delay ?? 2,
    retry_backoff: row?.retry_backoff ?? 1,
    expire_in: row?.expire_in ?? 900,
    dead_letter: row?.dead_letter ?? null,
  };
}

/**
 * Garante a fila com a política dada. Idempotente (primeira criação vence).
 */
export async function ensureQueue(definition: QueueDefinition): Promise<void> {
  const database = await getQueue();
  ensureQueueSync(database, definition);
}

function ensureQueueSync(database: DatabaseSync, definition: QueueDefinition): void {
  if (ensuredQueues.has(definition.name)) return;
  database
    .prepare(
      `INSERT INTO queue_queues (name, retry_limit, retry_delay, retry_backoff, expire_in, dead_letter)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO NOTHING`,
    )
    .run(
      definition.name,
      definition.retryLimit ?? null,
      definition.retryDelaySeconds ?? null,
      definition.retryBackoff === undefined ? null : definition.retryBackoff ? 1 : 0,
      definition.expireInSeconds ?? null,
      definition.deadLetter ?? null,
    );
  ensuredQueues.add(definition.name);
}

function isUniqueViolation(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(message);
}

/**
 * Publica um job. NUNCA lança: falha vira log + `null` (ack preservado).
 * `null` também quando o `jobId` já está pendente/ativo (dedupe).
 */
export async function sendJob<T extends object>(
  queueName: string,
  data: T,
  options: JobSendOptions = {},
): Promise<string | null> {
  try {
    const database = await getQueue();
    ensureQueueSync(database, { name: queueName });
    const policy = policyOf(database, queueName);
    const id = randomUUID();
    try {
      database
        .prepare(
          `INSERT INTO queue_jobs
             (id, name, data, state, retry_limit, retry_delay, retry_backoff, dead_letter,
              singleton_key, start_after, created_on)
           VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          queueName,
          JSON.stringify(data),
          policy.retry_limit,
          policy.retry_delay,
          policy.retry_backoff,
          policy.dead_letter,
          options.jobId ?? null,
          Date.now() + (options.startAfterSeconds ?? 0) * 1000,
          Date.now(),
        );
    } catch (err) {
      if (isUniqueViolation(err)) return null; // singleton ativo: já está na fila
      throw err;
    }
    return id;
  } catch (err) {
    logger.error('queue.send.failed', {
      queue: queueName,
      jobId: options.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function claimJobs(database: DatabaseSync, queueName: string, limit: number): ClaimedJob[] {
  const policy = policyOf(database, queueName);
  database.exec('BEGIN IMMEDIATE');
  try {
    const now = Date.now();
    // job ativo órfão (processo morreu no meio) volta para a fila
    database
      .prepare(
        `UPDATE queue_jobs SET state = 'created', started_on = NULL
         WHERE name = ? AND state = 'active' AND started_on IS NOT NULL AND started_on < ?`,
      )
      .run(queueName, now - policy.expire_in * 1000);

    const rows = database
      .prepare(
        `SELECT * FROM queue_jobs
         WHERE name = ? AND state = 'created' AND start_after <= ?
         ORDER BY created_on ASC LIMIT ?`,
      )
      .all(queueName, now, limit) as unknown as ClaimedJob[];

    for (const row of rows) {
      database.prepare(`UPDATE queue_jobs SET state = 'active', started_on = ? WHERE id = ?`).run(now, row.id);
    }
    database.exec('COMMIT');
    return rows;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

function finishJob(database: DatabaseSync, job: ClaimedJob, error: unknown): void {
  if (error === undefined) {
    database
      .prepare(`UPDATE queue_jobs SET state = 'completed', completed_on = ? WHERE id = ?`)
      .run(Date.now(), job.id);
    return;
  }
  const retryCount = job.retry_count + 1;
  const message = error instanceof Error ? error.message : String(error);
  if (retryCount > job.retry_limit) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database
        .prepare(`UPDATE queue_jobs SET state = 'dead', completed_on = ?, error = ? WHERE id = ?`)
        .run(Date.now(), message.slice(0, 1000), job.id);
      if (job.dead_letter) {
        database
          .prepare(
            `INSERT INTO queue_jobs (id, name, data, state, created_on)
             VALUES (?, ?, ?, 'created', ?)`,
          )
          .run(randomUUID(), job.dead_letter, job.data, Date.now());
      }
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      logger.error('queue.dlq.failed', { queue: job.name, jobId: job.id, message: String(err) });
    }
    logger.warn('queue.job.dead', { queue: job.name, jobId: job.id, error: message });
    return;
  }
  const delay = job.retry_delay * (job.retry_backoff ? 2 ** job.retry_count : 1);
  database
    .prepare(
      `UPDATE queue_jobs SET state = 'created', retry_count = ?, start_after = ?, started_on = NULL, error = ?
       WHERE id = ?`,
    )
    .run(retryCount, Date.now() + delay * 1000, message.slice(0, 1000), job.id);
}

function sleep(state: WorkerState, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (state.stopped) return resolve();
    state.wake = resolve;
    state.timer = setTimeout(() => {
      state.timer = null;
      state.wake = null;
      resolve();
    }, ms);
    state.timer.unref?.();
  });
}

/**
 * Consome a fila. O handler recebe 1 job por vez (batchSize default 1).
 * Erro do handler = retry com backoff até a DLQ.
 */
export async function workJobs<T = Record<string, unknown>>(
  queueName: string,
  handler: JobHandler<T>,
  options: WorkOptions = {},
): Promise<string> {
  const database = await getQueue();
  ensureQueueSync(database, { name: queueName });

  const batchSize = options.batchSize ?? 1;
  const pollMs = Math.max((options.pollingIntervalSeconds ?? 1) * 1000, 5);
  const concurrency = Math.max(options.localConcurrency ?? 1, 1);
  const states: WorkerState[] = Array.from({ length: concurrency }, () => ({
    stopped: false,
    timer: null,
    wake: null,
  }));
  for (const state of states) workers.add(state);

  const loop = async (state: WorkerState): Promise<void> => {
    while (!state.stopped) {
      let jobs: ClaimedJob[] = [];
      try {
        jobs = claimJobs(database, queueName, batchSize);
      } catch (err) {
        logger.error('queue.claim.failed', {
          queue: queueName,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      for (const job of jobs) {
        if (state.stopped) break;
        let error: unknown;
        try {
          await handler(JSON.parse(job.data) as T, {
            id: job.id,
            name: job.name,
            retryCount: job.retry_count,
          });
        } catch (err) {
          error = err ?? new Error('handler falhou');
        }
        try {
          finishJob(database, job, error);
        } catch (err) {
          logger.error('queue.finish.failed', {
            queue: queueName,
            jobId: job.id,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (!state.stopped) await sleep(state, pollMs);
    }
  };

  for (const state of states) void loop(state);
  return `sqlite-worker-${queueName}-${randomUUID().slice(0, 8)}`;
}

// ---------------------------------------------------------------------------
// Cron (5 campos: minuto hora dia-do-mês mês dia-da-semana)
// ---------------------------------------------------------------------------

function parseField(field: string, min: number, max: number): number[] {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step <= 0) throw new Error(`cron inválido: ${field}`);
    let start: number;
    let end: number;
    if (range === '*') {
      start = min;
      end = max;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-').map(Number);
      start = a;
      end = b;
    } else {
      start = Number(range);
      end = stepRaw === undefined ? start : max;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw new Error(`cron inválido: ${field}`);
    }
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

export function parseCron(expr: string): number[][] {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`cron inválido (5 campos): ${expr}`);
  const bounds: Array<[number, number]> = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 6],
  ];
  return fields.map((f, i) => parseField(f, bounds[i][0], bounds[i][1]));
}

function tzParts(date: Date, tz: string): { minute: number; hour: number; day: number; month: number; weekday: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    minute: '2-digit',
    hour: '2-digit',
    day: '2-digit',
    month: '2-digit',
    weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday ?? 'Sun');
  return {
    minute: Number(parts.minute),
    hour: Number(parts.hour),
    day: Number(parts.day),
    month: Number(parts.month),
    weekday: weekday === -1 ? 0 : weekday,
  };
}

function cronMatches(parsed: number[][], p: ReturnType<typeof tzParts>): boolean {
  return (
    parsed[0].includes(p.minute) &&
    parsed[1].includes(p.hour) &&
    parsed[2].includes(p.day) &&
    parsed[3].includes(p.month) &&
    parsed[4].includes(p.weekday)
  );
}

/** Próximo minuto que casa com o cron no fuso dado (epoch ms). */
export function nextCronRun(expr: string, tz: string, after: Date): number {
  const parsed = parseCron(expr);
  const d = new Date(after.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  for (let i = 0; i < 366 * 24 * 60; i += 1) {
    if (cronMatches(parsed, tzParts(d, tz))) return d.getTime();
    d.setMinutes(d.getMinutes() + 1);
  }
  throw new Error(`cron sem próxima execução em 1 ano: ${expr}`);
}

function tickSchedules(database: DatabaseSync): void {
  const now = Date.now();
  const due = database.prepare('SELECT * FROM queue_schedules WHERE next_run <= ?').all(now) as Array<
    Record<string, unknown>
  >;
  for (const s of due) {
    const runAt = Number(s.next_run);
    const name = String(s.name);
    const key = String(s.schedule_key);
    const next = nextCronRun(String(s.cron), String(s.tz), new Date(runAt + 60_000));
    database.exec('BEGIN IMMEDIATE');
    try {
      const updated = database
        .prepare('UPDATE queue_schedules SET next_run = ? WHERE name = ? AND schedule_key = ? AND next_run = ?')
        .run(next, name, key, runAt);
      if (Number(updated.changes) > 0) {
        database
          .prepare(
            `INSERT INTO queue_jobs (id, name, data, state, created_on, singleton_key)
             VALUES (?, ?, ?, 'created', ?, ?)`,
          )
          .run(randomUUID(), name, String(s.data), Date.now(), `sched:${name}:${key}:${runAt}`);
      }
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      logger.error('queue.schedule.failed', { name, message: String(err) });
    }
  }
}

function startScheduler(): void {
  if (schedulerTimer || !db) return;
  schedulerTimer = setInterval(() => {
    if (db) tickSchedules(db);
  }, 30_000);
  schedulerTimer.unref?.();
}

/** Agenda um job recorrente (cron). `key` separa schedules no mesmo nome. */
export async function scheduleJob<T extends object>(
  queueName: string,
  cron: string,
  data: T = {} as T,
  options: ScheduleOptions = {},
): Promise<void> {
  const database = await getQueue();
  ensureQueueSync(database, { name: queueName });
  const key = options.key ?? '';
  const tz = options.tz ?? 'UTC';
  const next = nextCronRun(cron, tz, new Date());
  database
    .prepare(
      `INSERT INTO queue_schedules (name, schedule_key, cron, data, tz, next_run)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(name, schedule_key) DO UPDATE SET
         cron = excluded.cron, data = excluded.data, tz = excluded.tz, next_run = excluded.next_run`,
    )
    .run(queueName, key, cron, JSON.stringify(data), tz, next);
  startScheduler();
}

/** Profundidade (pendentes + ativos + mortos) de uma fila. 0 se indisponível. */
export async function queueDepth(queueName: string): Promise<number> {
  try {
    const database = await getQueue();
    const row = database
      .prepare(`SELECT count(*) AS n FROM queue_jobs WHERE name = ? AND state IN ('created', 'active', 'dead')`)
      .get(queueName) as { n?: number | bigint } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}
