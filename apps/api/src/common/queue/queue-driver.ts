/**
 * Driver de fila do `apps/api`.
 *
 * A fila durável é SQLite (`@aurum-bit/queue`, tabelas `queue_*` no mesmo
 * arquivo do Prisma).
 *
 * - `sqlite` (DEFAULT): jobs persistidos no arquivo SQLite.
 *   Sobrevivem a restart, têm retry com backoff e DLQ.
 * - `memory`: fila in-memory (testes/dev sem banco). Em produção o boot emite
 *   ERROR exatamente por isso — degradar em silêncio é o que não pode existir.
 *
 * O contrato dos produtores é `add(name, data, { jobId })`: `jobId` vira
 * `singleton_key` na fila (dedupe) e os consumidores seguem idempotentes por
 * eventId.
 */
import { Logger } from '@nestjs/common';
import { sendJob } from '@aurum-bit/queue';

export type QueueDriver = 'memory' | 'sqlite';

export const QUEUE_DRIVERS: readonly QueueDriver[] = ['memory', 'sqlite'];

/** Driver efetivo. Valor inválido falha na hora (`env.schema.ts` barra no boot). */
export function queueDriver(): QueueDriver {
  const raw = (process.env.QUEUE_DRIVER ?? '').trim().toLowerCase();
  if (raw === '') return 'sqlite';
  if (raw === 'postgres') return 'sqlite'; // alias aceito: a fila durável é SQLite
  if (!(QUEUE_DRIVERS as readonly string[]).includes(raw)) {
    throw new Error(`QUEUE_DRIVER inválido: "${raw}" (esperado: ${QUEUE_DRIVERS.join('|')})`);
  }
  return raw as QueueDriver;
}

/** Única condição em que a degradação para in-memory vira ERROR. */
function isProduction(): boolean {
  return (process.env.NODE_ENV ?? '').toLowerCase() === 'production';
}

const logger = new Logger('QueueDriver');
const announced = new Set<string>();

/**
 * Resolve o driver e registra UMA vez por fila qual está ativo. Nunca
 * silencioso: `memory` fora de produção = log informativo; `memory` em
 * produção = ERROR.
 */
export function announceQueueDriver(scope: string): QueueDriver {
  const driver = queueDriver();
  if (announced.has(scope)) return driver;
  announced.add(scope);
  const detail = JSON.stringify({ event: 'queue.driver', queue: scope, driver });
  if (driver === 'memory' && isProduction()) {
    logger.error(
      `${detail} — em produção NADA é enfileirado; use QUEUE_DRIVER=sqlite (fila no banco)`,
    );
  } else if (driver === 'memory') {
    logger.log(`${detail} — fila in-memory (dev/test)`);
  } else {
    logger.log(detail);
  }
  return driver;
}

/** Opções mínimas que todo port de fila aceita (compatível com os ports). */
export interface QueueAddOptions {
  jobId: string;
}

/**
 * Adapter genérico de produção: implementa o port `add` sobre a fila SQLite.
 * Erros nunca propagam (`sendJob` captura): o request que enfileirou continua.
 */
export class SqliteJobQueue<TData extends object, TOpts extends QueueAddOptions = QueueAddOptions> {
  constructor(private readonly queueName: string) {}

  async add(_name: string, data: TData, opts: TOpts): Promise<{ id: string } | null> {
    const id = await sendJob(this.queueName, data, { jobId: opts.jobId });
    return id === null ? null : { id };
  }
}

/** Reset do registro de anúncios — só para teste. */
export function resetQueueDriverAnnouncements(): void {
  announced.clear();
}
