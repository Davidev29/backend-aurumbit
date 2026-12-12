import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { RetentionMetrics } from './retention.metrics';
import { RETENTION_QUEUE, allRetentionJobs, type RetentionJobName } from './retention.queues';
import { runRetentionPolicy, type RetentionPolicyResult, type RetentionSqlRunner } from './retention.service';

// Agendador da retenção (Fase 6).
// - Sem Redis: o repeat BullMQ foi removido. O agendamento é o timer local
//   abaixo (`RETENTION_CRON_ENABLED=1`), que roda no próprio processo da API.
// - Execução default é dry-run (`RETENTION_DRY_RUN=0` p/ purge real de 1
//   batch — TODO wiring com Pools reais por domínio; sem `DATABASE_URL_*`
//   o tick é no-op registrado, nunca fantasma).
// - Sem nova dependência (`@nestjs/schedule` não instalado): timers nativos
//   com `unref()`; `onModuleInit` só agenda com `RETENTION_CRON_ENABLED=1`
//   (testes chamam `runDaily` direto — determinístico).

export const RETENTION_DAILY_MS = 24 * 60 * 60 * 1000;

function isDryRun(): boolean {
  return (process.env.RETENTION_DRY_RUN ?? '1') !== '0';
}

function nullDb(): RetentionSqlRunner {
  return { query: async () => ({ rowCount: 0, rows: [{ count: 0 }] }) };
}

@Injectable()
export class RetentionCron implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RetentionCron.name);
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private destroyed = false;
  readonly metrics = new RetentionMetrics();

  /** Tick diário de todas as políticas (dry-run default). */
  async runDaily(
    db: RetentionSqlRunner = nullDb(),
    now: Date = new Date(),
    dryRun = isDryRun(),
  ): Promise<{ results: RetentionPolicyResult[]; dryRun: boolean }> {
    const results: RetentionPolicyResult[] = [];
    for (const job of allRetentionJobs()) {
      const r = await runRetentionPolicy(db, this.metrics, job as RetentionJobName, { dryRun, now });
      results.push(r);
    }
    this.logger.log(
      JSON.stringify({
        event: 'retention.daily',
        dryRun,
        counts: Object.fromEntries(results.map((r) => [r.policy, r.count])),
        at: now.toISOString(),
      }),
    );
    return { results, dryRun };
  }

  /**
   * Compat: o agendamento agora é local (timer em `onModuleInit`), não há mais
   * repeat em fila externa. Retorna sempre `registered: false` — quem chama
   * não deve esperar job agendado aqui.
   */
  async registerRepeats(): Promise<{ registered: boolean; queue: string; jobs: RetentionJobName[] }> {
    return { registered: false, queue: RETENTION_QUEUE, jobs: allRetentionJobs() };
  }

  onModuleInit(): void {
    void this.registerRepeats();
    if (process.env.RETENTION_CRON_ENABLED !== '1') return;
    const tick = (): void => {
      if (this.destroyed) return;
      this.runDaily()
        .catch((e) => this.logger.error(`retention daily falhou: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => {
          if (!this.destroyed) {
            const t = setTimeout(tick, RETENTION_DAILY_MS);
            t.unref?.();
            this.timers.push(t);
          }
        });
    };
    const first = setTimeout(tick, RETENTION_DAILY_MS);
    first.unref?.();
    this.timers.push(first);
    this.logger.log(JSON.stringify({ event: 'retention.cron.armed', queue: RETENTION_QUEUE, dryRun: isDryRun() }));
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    for (const t of this.timers) clearTimeout(t as unknown as NodeJS.Timeout);
    this.timers = [];
  }
}
