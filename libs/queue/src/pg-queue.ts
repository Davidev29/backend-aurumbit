/**
 * Fila durável em PostgreSQL (pg-boss) — substitui BullMQ/Redis.
 *
 * Princípios (mesmos da decisão original do driver de fila):
 * - Produtor NUNCA derruba o request: `sendJob` captura a falha, loga e
 *   devolve `null` (o ack do webhook não depende da fila; a reconciliação
 *   cobre o gap).
 * - Consumidor propaga o erro: o handler que lança volta o job para retry
 *   (backoff exponencial) até o `retryLimit`; depois vai para a DLQ da fila.
 * - Idempotência: `jobId` vira `singletonKey` (mesmo evento não duplica
 *   enquanto o job está na fila; os handlers também são idempotentes por
 *   eventId).
 * - Dependência única: Postgres. Sem Redis, sem serviço extra.
 */
import type { PgBoss } from 'pg-boss';

export interface QueueLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const silentLogger: QueueLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };
let logger: QueueLogger = silentLogger;

export interface QueueStartOptions {
  connectionString: string;
  /** Schema do pg-boss (default `queue`, criado pelo init-consolidated.sql). */
  schema?: string;
  /** Conexões do pool (default 10). */
  max?: number;
  logger?: QueueLogger;
}

export interface QueueDefinition {
  name: string;
  retryLimit?: number;
  /** Delay base do retry, em segundos. */
  retryDelaySeconds?: number;
  /** Backoff exponencial (default true). */
  retryBackoff?: boolean;
  /** Segundos até o job ativo ser considerado órfão (default do pg-boss = 900). */
  expireInSeconds?: number;
  /** Fila que recebe o job quando o retry esgota. */
  deadLetter?: string;
}

export interface JobSendOptions {
  /** Dedupe/idempotência: vira `singletonKey`. */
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

/** URL da fila: `DATABASE_URL_QUEUE` (role app_queue) ou `DATABASE_URL`. */
export function queueConnectionString(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL_QUEUE ?? env.DATABASE_URL;
  if (!url || url.trim() === '') {
    throw new Error(
      'DATABASE_URL_QUEUE (ou DATABASE_URL) é obrigatório para a fila Postgres',
    );
  }
  return url;
}

let boss: PgBoss | null = null;
let starting: Promise<PgBoss> | null = null;
const ensuredQueues = new Set<string>();

async function createBoss(options: QueueStartOptions): Promise<PgBoss> {
  if (options.logger) logger = options.logger;
  // require lazy: `pg-boss` é ESM-only (engines >=22.12; Node carrega via
  // require(ESM)). Carregar só quando a fila realmente inicia mantém o módulo
  // fora do grafo do Jest (specs de unidade nunca abrem conexão).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PgBoss } = require('pg-boss') as typeof import('pg-boss');
  const instance = new PgBoss({
    connectionString: options.connectionString,
    schema: options.schema ?? 'queue',
    max: options.max ?? 10,
    application_name: 'aurum-queue',
    // PgBouncer em transaction pooling não sustenta LISTEN/NOTIFY; o polling
    // do pg-boss cobre sem a conexão dedicada.
    useListenNotify: false,
  });
  instance.on('error', (err: unknown) => {
    logger.error('queue.error', { message: err instanceof Error ? err.message : String(err) });
  });
  await instance.start();
  logger.info('queue.ready', { schema: options.schema ?? 'queue' });
  return instance;
}

/** Start idempotente (singleton por processo). */
export async function startQueue(options: QueueStartOptions): Promise<PgBoss> {
  if (boss) return boss;
  if (starting) return starting;
  starting = createBoss(options);
  try {
    boss = await starting;
    return boss;
  } finally {
    starting = null;
  }
}

/** Start lazy a partir do ambiente (usado por produtores). */
export async function getQueue(): Promise<PgBoss> {
  if (boss) return boss;
  return startQueue({ connectionString: queueConnectionString() });
}

/** Encerra o processo de fila (shutdown gracioso). Idempotente. */
export async function stopQueue(): Promise<void> {
  const current = boss;
  boss = null;
  ensuredQueues.clear();
  if (current) {
    await current.stop();
    logger.info('queue.stopped');
  }
}

/**
 * Garante a fila com a política dada. Idempotente no pg-boss
 * (`ON CONFLICT DO NOTHING`): a primeira criação vence.
 */
export async function ensureQueue(definition: QueueDefinition): Promise<void> {
  if (ensuredQueues.has(definition.name)) return;
  const instance = await getQueue();
  await instance.createQueue(definition.name, {
    retryLimit: definition.retryLimit,
    retryDelay: definition.retryDelaySeconds,
    retryBackoff: definition.retryBackoff,
    expireInSeconds: definition.expireInSeconds,
    deadLetter: definition.deadLetter,
  });
  ensuredQueues.add(definition.name);
}

/**
 * Publica um job. NUNCA lança: falha vira log + `null` (ack preservado).
 */
export async function sendJob<T extends object>(
  queueName: string,
  data: T,
  options: JobSendOptions = {},
): Promise<string | null> {
  try {
    const instance = await getQueue();
    // Fallback: se o consumidor ainda não subiu, a fila é criada com defaults
    // (createQueue é no-op quando já existe com a política do workers).
    await ensureQueue({ name: queueName });
    return await instance.send(queueName, data, {
      singletonKey: options.jobId,
      startAfter: options.startAfterSeconds,
    });
  } catch (err) {
    logger.error('queue.send.failed', {
      queue: queueName,
      jobId: options.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Consome a fila. O handler recebe 1 job por vez (batchSize default 1).
 * Erro do handler = retry do pg-boss (backoff exponencial) até a DLQ.
 */
export async function workJobs<T = Record<string, unknown>>(
  queueName: string,
  handler: JobHandler<T>,
  options: WorkOptions = {},
): Promise<string> {
  const instance = await getQueue();
  return instance.work<T>(
    queueName,
    {
      batchSize: options.batchSize ?? 1,
      pollingIntervalSeconds: options.pollingIntervalSeconds,
      localConcurrency: options.localConcurrency,
    },
    async (jobs) => {
      let result: unknown;
      for (const job of jobs) {
        result = await handler(job.data, {
          id: job.id,
          name: job.name,
          retryCount: job.retryCount,
        });
      }
      return result;
    },
  );
}

/** Agenda um job recorrente (cron). `key` separa schedules no mesmo nome. */
export async function scheduleJob<T extends object>(
  queueName: string,
  cron: string,
  data: T = {} as T,
  options: ScheduleOptions = {},
): Promise<void> {
  const instance = await getQueue();
  await instance.schedule(queueName, cron, data, { key: options.key, tz: options.tz });
}

/** Profundidade (jobs pendentes/ativos/falhos) de uma fila. 0 se indisponível. */
export async function queueDepth(queueName: string): Promise<number> {
  try {
    const instance = await getQueue();
    const stats = await instance.getQueueStats(queueName);
    let total = 0;
    for (const s of stats) {
      total += s.queuedCount + s.activeCount + s.failedCount;
    }
    return total;
  } catch {
    return 0;
  }
}

/** Só para testes: injeta um PgBoss falso e limpa o cache de filas. */
export function __setQueueForTests(instance: PgBoss | null, queueLogger?: QueueLogger): void {
  boss = instance;
  starting = null;
  ensuredQueues.clear();
  logger = queueLogger ?? silentLogger;
}
