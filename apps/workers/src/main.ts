import {
  ensureQueue,
  queueConnectionString,
  scheduleJob,
  sendJob,
  startQueue,
  stopQueue,
  workJobs,
} from '@aurum-bit/queue';
import dotenv from 'dotenv';
import pino from 'pino';
import { z } from 'zod';
import { handleSyncJob } from './queues/licensing.sync';
import { runEvaluateTick } from './queues/licensing.evaluate';
import { LICENSING_QUEUES, SYNC_BACKOFF_MS, SYNC_MAX_ATTEMPTS } from './queues/licensing.queues';
import { handleLicensingIssueJob } from './queues/licensing.issue';
import { BILLING_QUEUES } from './queues/billing.queues';
import { handleBillingApplyJob } from './queues/billing.apply';
import { FINANCE_QUEUES } from './queues/finance.queues';
import {
  FINANCE_PROJECTION_QUEUE,
  PROJECTION_INVALIDATION_MS,
  handleFinanceProjectionJob,
  runProjectionInvalidationTick,
} from './queues/finance.projection';
import { FinanceWorkerMetrics } from './queues/finance.metrics';
import { handleFinanceSyncJob } from './queues/finance.sync';
import {
  FINANCE_AUTO_CHARGE_ENDPOINT,
  FINANCE_AUTO_CHARGE_QUEUE,
  FINANCE_BILL_PAY_ENDPOINT,
  FINANCE_BILL_PAY_QUEUE,
  handleFinanceAutomationJob,
} from './queues/finance.automation';
import { runReconTick } from './queues/billing.recon';
import { PAYMENT_CONFIRMED_TOPIC, fanOutPaymentConfirmed } from './queues/comms.fanout';
import { OUTBOX_RELAY_MODELS, prismaOutboxStore, runOutboxRelayTick } from './queues/outbox.relay';

import { PrismaClient } from '@prisma/client';

dotenv.config();

// Fila durável em SQLite (node:sqlite). Os workers consomem as tabelas
// `queue_*` do mesmo arquivo do banco Prisma (`DATABASE_URL_SQLITE`).
const envSchema = z
  .object({
    QUEUE_SQLITE_URL: z.string().min(1).optional(),
    DATABASE_URL_SQLITE: z.string().min(1).optional(),
    API_BASE_URL: z.string().default('http://localhost:3000'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .refine((v) => Boolean(v.QUEUE_SQLITE_URL ?? v.DATABASE_URL_SQLITE), {
    message: 'DATABASE_URL_SQLITE (ou QUEUE_SQLITE_URL) é obrigatório para a fila SQLite',
  });

function loadEnv() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Env inválida (fail-fast): ${details}`);
  }
  return parsed.data;
}

const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL });

/** Adapter do logger da lib de fila para o pino. */
const queueLogger = {
  info: (message: string, meta?: Record<string, unknown>) => logger.info(meta ?? {}, message),
  warn: (message: string, meta?: Record<string, unknown>) => logger.warn(meta ?? {}, message),
  error: (message: string, meta?: Record<string, unknown>) => logger.error(meta ?? {}, message),
};

async function main(): Promise<void> {
  await startQueue({
    connectionString: queueConnectionString(process.env),
    logger: queueLogger,
  });

  // --- Política das filas --------------------------------------------------
  // DLQs primeiro: o consumidor de DLQ precisa existir antes do dead letter.
  await ensureQueue({ name: LICENSING_QUEUES.dlq });
  await ensureQueue({ name: BILLING_QUEUES.dlq });
  await ensureQueue({ name: FINANCE_QUEUES.dlq });

  await ensureQueue({
    name: LICENSING_QUEUES.evaluate,
    retryLimit: 2,
    retryDelaySeconds: 30,
    retryBackoff: true,
  });
  await ensureQueue({
    name: LICENSING_QUEUES.sync,
    retryLimit: SYNC_MAX_ATTEMPTS,
    retryDelaySeconds: SYNC_BACKOFF_MS / 1000,
    retryBackoff: true,
    deadLetter: LICENSING_QUEUES.dlq,
  });
  await ensureQueue({
    name: LICENSING_QUEUES.issue,
    retryLimit: 5,
    retryDelaySeconds: 2,
    retryBackoff: true,
    deadLetter: LICENSING_QUEUES.dlq,
  });
  await ensureQueue({
    name: BILLING_QUEUES.webhookApply,
    retryLimit: 5,
    retryDelaySeconds: 2,
    retryBackoff: true,
    deadLetter: BILLING_QUEUES.dlq,
  });
  await ensureQueue({
    name: BILLING_QUEUES.recon,
    retryLimit: 2,
    retryDelaySeconds: 60,
    retryBackoff: true,
  });
  await ensureQueue({
    name: BILLING_QUEUES.fanout,
    retryLimit: 5,
    retryDelaySeconds: 2,
    retryBackoff: true,
    deadLetter: BILLING_QUEUES.dlq,
  });
  await ensureQueue({ name: 'communications.send', retryLimit: 5, retryDelaySeconds: 5, retryBackoff: true });
  await ensureQueue({
    name: FINANCE_QUEUES.sync,
    retryLimit: 5,
    retryDelaySeconds: 2,
    retryBackoff: true,
    deadLetter: FINANCE_QUEUES.dlq,
  });
  for (const name of [FINANCE_BILL_PAY_QUEUE, FINANCE_AUTO_CHARGE_QUEUE, FINANCE_PROJECTION_QUEUE]) {
    await ensureQueue({ name, retryLimit: 5, retryDelaySeconds: 2, retryBackoff: true, deadLetter: FINANCE_QUEUES.dlq });
  }
  await ensureQueue({ name: 'aurum-bit-events', retryLimit: 5, retryDelaySeconds: 2, retryBackoff: true });

  // --- Agendamentos (cron no banco; sobrevive a restart) --------------------
  // evaluate a cada 5min; recon hourly e diário 03:00 America/Sao_Paulo.
  await scheduleJob(LICENSING_QUEUES.evaluate, '*/5 * * * *', {}, { key: 'evaluate-5min' });
  await scheduleJob(BILLING_QUEUES.recon, '0 * * * *', { window: 'hourly' }, { key: 'hourly' });
  await scheduleJob(
    BILLING_QUEUES.recon,
    '0 3 * * *',
    { window: 'daily' },
    { key: 'daily', tz: 'America/Sao_Paulo' },
  );

  // --- Consumidores --------------------------------------------------------
  await workJobs(LICENSING_QUEUES.evaluate, async () => {
    const out = await runEvaluateTick({ apiBaseUrl: env.API_BASE_URL });
    logger.info({ window: out.window, status: out.status }, 'licensing.evaluate tick ok');
    return out;
  });

  await workJobs(
    LICENSING_QUEUES.sync,
    async (data, envelope) =>
      handleSyncJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          maxAttempts: SYNC_MAX_ATTEMPTS,
          // Efeito real (upsert entitlement + outbox + cache) vive na API
          // (LicensingSyncService.handleEnvelope, AccessModule — Fase 4 pluga
          // via HTTP interno). O worker nunca escreve PG direto aqui; registra
          // e confirma para manter o pipeline drenando sem fantasma.
          // TODO(Fase 4): POST interno p/ API com idempotency eventId.
          applyEnvelope: async (syncEnvelope) => {
            logger.info(
              { eventId: syncEnvelope.eventId, topic: syncEnvelope.topic },
              'licensing.sync envelope recebido (TODO Fase 4: aplicar via API)',
            );
          },
          moveToDlq: async (jobId, dlqData, reason) => {
            await sendJob(LICENSING_QUEUES.dlq, dlqData, { jobId });
            logger.warn({ jobId, eventId: dlqData.eventId, reason }, 'licensing.sync → DLQ');
          },
        },
      ),
    { localConcurrency: 5 },
  );

  await workJobs('communications.send', async (data) => {
    const d = data as { eventId?: string; template?: string };
    logger.info(
      { eventId: d?.eventId, template: d?.template },
      'communications.send stub (TODO Fase 4: Resend idempotencyKey=eventId)',
    );
    return { stub: true };
  });

  // --- Billing (Fase 4) ----------------------------------------------------
  const billingInternalKey = process.env.INTERNAL_WEBHOOK_KEY ?? '';
  if (!billingInternalKey) {
    logger.warn('billing.webhook.apply sem INTERNAL_WEBHOOK_KEY (applies falharão p/ DLQ)');
  }

  await workJobs(
    BILLING_QUEUES.webhookApply,
    async (data, envelope) =>
      handleBillingApplyJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          apiBaseUrl: env.API_BASE_URL,
          internalKey: billingInternalKey,
          moveToDlq: async (jobId, dlqData, reason) => {
            await sendJob(BILLING_QUEUES.dlq, dlqData, { jobId });
            logger.warn({ jobId, eventId: dlqData.eventId, reason }, 'billing.webhook.apply → DLQ');
          },
        },
      ),
    { localConcurrency: 5 },
  );

  await workJobs(
    LICENSING_QUEUES.issue,
    async (data, envelope) =>
      handleLicensingIssueJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          apiBaseUrl: env.API_BASE_URL,
          internalKey: billingInternalKey,
          moveToDlq: async (jobId, dlqData, reason) => {
            await sendJob(LICENSING_QUEUES.dlq, dlqData, { jobId });
            logger.warn({ jobId, eventId: dlqData.eventId, reason }, 'licensing.issue → DLQ');
          },
        },
      ),
    { localConcurrency: 5 },
  );

  await workJobs<{ window?: string }>(BILLING_QUEUES.recon, async (data) => {
    const out = await runReconTick({
      listPending: async () => [],
      fetchRemote: async () => null,
      emitSynthetic: async (eventId) => {
        logger.info({ eventId }, 'billing.recon sintético (TODO: outbox + fila)');
      },
      alert: async (detail) => logger.warn({ detail }, 'billing.recon divergência (TODO: alerta+e-mail admin)'),
      notifyAdmin: async () => undefined,
    });
    logger.info({ window: data?.window, ...out }, 'billing.recon tick ok');
    return out;
  });

  await workJobs(
    BILLING_QUEUES.fanout,
    async (data, envelope) => {
      const d = data as { eventId?: string; topic?: string; payload?: unknown };
      const fanoutEnvelope = {
        eventId: String(d?.eventId ?? envelope.id),
        topic: String(d?.topic ?? PAYMENT_CONFIRMED_TOPIC),
        payload: d?.payload,
      };
      const result = await fanOutPaymentConfirmed(fanoutEnvelope, {
        // access: espelhar entitlement via fila sync (POST interno idempotente na API).
        toAccess: async (e) => {
          await sendJob(
            LICENSING_QUEUES.sync,
            { eventId: e.eventId, topic: e.topic, payload: (e.payload ?? {}) as Record<string, unknown> },
            { jobId: e.eventId },
          );
        },
        // licensing: issue/renova licença a partir do pagamento confirmado.
        toLicensing: async (e) => {
          await sendJob(
            LICENSING_QUEUES.issue,
            { eventId: e.eventId, topic: e.topic, payload: (e.payload ?? {}) as Record<string, unknown> },
            { jobId: e.eventId },
          );
        },
        // Fase 5: finance real — enfileira em `finance.sync` com
        // `jobId = eventId` (o consumidor API é idempotente por eventId).
        toFinance: async (e) => {
          await sendJob(
            FINANCE_QUEUES.sync,
            { eventId: e.eventId, topic: e.topic, payload: (e.payload ?? {}) as Record<string, unknown> },
            { jobId: e.eventId },
          );
        },
        toNotifications: async (e) => {
          await sendJob(
            'communications.send',
            {
              eventId: e.eventId,
              template: 'payment-confirmed',
              templateVersion: 1,
              idempotencyKey: e.eventId,
            },
            { jobId: e.eventId },
          );
        },
      });
      logger.info({ eventId: fanoutEnvelope.eventId, result }, 'billing.fanout ok');
      return result;
    },
    { localConcurrency: 5 },
  );

  // --- Finance (Fase 5) ----------------------------------------------------
  const financeInternalKey = process.env.INTERNAL_WEBHOOK_KEY ?? '';
  if (!financeInternalKey) {
    logger.warn('finance.sync sem INTERNAL_WEBHOOK_KEY (applies falharão p/ DLQ)');
  }

  await workJobs(
    FINANCE_QUEUES.sync,
    async (data, envelope) =>
      handleFinanceSyncJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          apiBaseUrl: env.API_BASE_URL,
          internalKey: financeInternalKey,
          moveToDlq: async (jobId, dlqData, reason) => {
            await sendJob(FINANCE_QUEUES.dlq, dlqData, { jobId });
            logger.warn({ jobId, eventId: dlqData.eventId, reason }, 'finance.sync → DLQ');
          },
        },
      ),
    { localConcurrency: 5 },
  );

  const financeAutomationDlq = async (jobId: string, data: Record<string, unknown>, reason: string) => {
    await sendJob(FINANCE_QUEUES.dlq, data, { jobId });
    logger.warn({ jobId, reason }, 'finance.automation → DLQ');
  };

  await workJobs(
    FINANCE_BILL_PAY_QUEUE,
    async (data, envelope) =>
      handleFinanceAutomationJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          apiBaseUrl: env.API_BASE_URL,
          internalKey: financeInternalKey,
          endpoint: FINANCE_BILL_PAY_ENDPOINT,
          moveToDlq: financeAutomationDlq,
        },
      ),
    { localConcurrency: 3 },
  );

  await workJobs(
    FINANCE_AUTO_CHARGE_QUEUE,
    async (data, envelope) =>
      handleFinanceAutomationJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          apiBaseUrl: env.API_BASE_URL,
          internalKey: financeInternalKey,
          endpoint: FINANCE_AUTO_CHARGE_ENDPOINT,
          moveToDlq: financeAutomationDlq,
        },
      ),
    { localConcurrency: 3 },
  );

  // --- Projeções (Fase 5) --------------------------------------------------
  const financeMetrics = new FinanceWorkerMetrics();
  await workJobs(
    FINANCE_PROJECTION_QUEUE,
    async (data, envelope) =>
      handleFinanceProjectionJob(
        { id: envelope.id, data, attemptsMade: envelope.retryCount },
        {
          apiBaseUrl: env.API_BASE_URL,
          // Chave interna dedicada quando configurada (INTERNAL_PROJECTION_KEY),
          // senão a compartilhada do pipeline (INTERNAL_WEBHOOK_KEY).
          internalKey: process.env.INTERNAL_PROJECTION_KEY ?? financeInternalKey,
          moveToDlq: async (jobId, dlqData, reason) => {
            await sendJob(FINANCE_QUEUES.dlq, dlqData, { jobId });
            financeMetrics.inc('finance.projection.dlq');
            logger.warn({ jobId, data: dlqData, reason }, 'finance.projection.compute → DLQ');
          },
        },
      ),
    { localConcurrency: 2 },
  );

  // Ticker de invalidação de snapshots (safety net; a invalidação primária é
  // por evento via `POST .../internal/transaction-posted` a cada
  // FinanceTransactionPosted). Roda sem fila dedicada (setInterval + unref,
  // mesmo padrão do outbox.relay): erro só loga, o próximo tick retenta.
  const projectionInvalidationTick = async (): Promise<void> => {
    try {
      const out = await runProjectionInvalidationTick({
        apiBaseUrl: env.API_BASE_URL,
        internalKey: financeInternalKey,
      });
      financeMetrics.inc('finance.projection.invalidated', out.invalidated);
      logger.debug({ ...out }, 'finance.projection invalidation tick ok');
    } catch (err) {
      logger.error({ err }, 'finance.projection invalidation tick falhou');
    }
  };
  const projectionTimer = setInterval(() => {
    void projectionInvalidationTick().catch((err) => logger.error({ err }, 'finance.projection tick falhou'));
  }, PROJECTION_INVALIDATION_MS);
  projectionTimer.unref?.();

  // Relay Outbox por domínio: ticker que drena as outboxes do schema único →
  // fila SQLite (`jobId = eventId`, marca published). Purge 30d fica com a
  // retenção (`retention.outbox-purge`), nunca ad-hoc.
  const prisma = new PrismaClient();
  const relayQueue = {
    add: async (_type: string, relayEnvelope: Record<string, unknown>, opts: { jobId: string }) =>
      sendJob('aurum-bit-events', relayEnvelope, { jobId: opts.jobId }),
  };
  const relayDomains = OUTBOX_RELAY_MODELS.map((model) => ({
    domain: model,
    store: prismaOutboxStore(prisma, model),
    queue: relayQueue,
  }));
  const relayTick = async (): Promise<void> => {
    const out = await runOutboxRelayTick(relayDomains);
    if (out.published > 0 || out.failedEventIds) logger.info({ ...out }, 'outbox.relay tick');
  };
  const relayTimer = setInterval(() => {
    void relayTick().catch((err) => logger.error({ err }, 'outbox.relay tick falhou'));
  }, 30_000);
  relayTimer.unref?.();

  logger.info(
    {
      queues: [
        LICENSING_QUEUES.evaluate,
        LICENSING_QUEUES.sync,
        LICENSING_QUEUES.issue,
        LICENSING_QUEUES.dlq,
        'communications.send',
        BILLING_QUEUES.webhookApply,
        BILLING_QUEUES.recon,
        BILLING_QUEUES.fanout,
        BILLING_QUEUES.dlq,
        FINANCE_QUEUES.sync,
        FINANCE_BILL_PAY_QUEUE,
        FINANCE_AUTO_CHARGE_QUEUE,
        FINANCE_PROJECTION_QUEUE,
        FINANCE_QUEUES.dlq,
      ],
    },
    'workers ready (licensing + billing + comms-stub + finance-sync + finance-projection + finance-automation)',
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'workers shutdown');
    clearInterval(relayTimer);
    clearInterval(projectionTimer);
    await stopQueue();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main().catch((err) => {
  logger.fatal({ err }, 'workers boot failed');
  process.exit(1);
});
