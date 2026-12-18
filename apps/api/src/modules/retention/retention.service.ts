import type { PrismaClient } from '@prisma/client';
import { RetentionMetrics } from './retention.metrics';
import type { RetentionJobName } from './retention.queues';

// Políticas de retenção (Fase 6, PROJECT.md §4 + LGPD).
// AUDITORIA FORA DESTE MÓDULO: `AuditAuditEvent` e `AuditSecurityEvent` NUNCA
// entram nos jobs/policies abaixo (nem em purge real futuro). São append-only;
// o lifecycle é exclusivo por export/retenção administrativa após 5 anos
// (docs/RUNBOOKS/audit.md, docs/LGPD.md §1). Qualquer DELETE/UPDATE na trilha
// quebra a cadeia de custódia.
//
// Execução via Prisma/SQLite (`PrismaService` no runtime):
// - dry-run (default): conta elegíveis sem mutar + métrica `retention.dry_run`.
// - purge real: executa 1 batch por tick (idempotente no próximo tick).
export const RETENTION_POLICIES = {
  outboxPurge: { retentionDays: 30, description: 'outbox_events publicados há +30d → DELETE' },
  emailVarsAnon: { retentionDays: 90, description: 'email vars com PII há +90d → anonimiza vars' },
  sessionPurge: { retentionDays: 30, description: 'sessões expiradas há +30d (exp+30d) → DELETE' },
  ipHashPurge: { retentionDays: 90, description: 'ip_hash há +90d → anonimiza (null)' },
  deviceHashAnon: { retentionDays: 365, description: 'device_hash de licença expirada há +12m → anonimiza' },
} as const;

export const RETENTION_BATCH = 500;

/** Cliente Prisma usado pela retenção (`PrismaService` no runtime). */
export type RetentionDb = PrismaClient;

export interface RetentionPolicyResult {
  policy: RetentionJobName;
  dryRun: boolean;
  /** Elegíveis (dry-run) ou removidos/anonimizados (purge real). */
  count: number;
  cutoff: string;
}

/** Corte (`now - days`). */
export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

const POLICY_DAYS: Record<RetentionJobName, number> = {
  'retention.outbox-purge': 30,
  'retention.email-vars-anon': 90,
  'retention.session-purge': 30,
  'retention.ip-hash-purge': 90,
  'retention.device-hash-anon': 365,
};

/** Delegates de outbox por domínio no schema único. */
const OUTBOX_MODELS = [
  'authOutboxEvent',
  'customersOutboxEvent',
  'productsOutboxEvent',
  'accessOutboxEvent',
  'licensingOutboxEvent',
  'billingOutboxEvent',
  'financeFinanceOutboxEvent',
] as const;

interface OutboxDelegate {
  count(args: { where: { published: boolean; occurredAt: { lt: Date } } }): Promise<number>;
  findMany(args: {
    where: { published: boolean; occurredAt: { lt: Date } };
    select: { id: true };
    take: number;
    orderBy: { occurredAt: 'asc' };
  }): Promise<Array<{ id: string }>>;
  deleteMany(args: { where: { id: { in: string[] } } }): Promise<{ count: number }>;
}

function outbox(db: RetentionDb, model: (typeof OUTBOX_MODELS)[number]): OutboxDelegate {
  return (db as unknown as Record<(typeof OUTBOX_MODELS)[number], OutboxDelegate>)[model];
}

function nonEmptyJson(value: unknown): boolean {
  return value !== null && typeof value === 'object' && Object.keys(value as object).length > 0;
}

/** Conta elegíveis de UMA política (sem mutar). */
export async function countRetention(db: RetentionDb, policy: RetentionJobName, now: Date = new Date()): Promise<number> {
  const cutoff = retentionCutoff(now, POLICY_DAYS[policy]);
  switch (policy) {
    case 'retention.outbox-purge': {
      let total = 0;
      for (const model of OUTBOX_MODELS) {
        total += await outbox(db, model).count({ where: { published: true, occurredAt: { lt: cutoff } } });
      }
      return total;
    }
    case 'retention.email-vars-anon': {
      const rows = await db.communicationsEmailMessage.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { variables: true },
      });
      return rows.filter((r) => nonEmptyJson(r.variables)).length;
    }
    case 'retention.session-purge':
      return db.authAuthSession.count({ where: { expires_at: { lt: cutoff } } });
    case 'retention.ip-hash-purge':
      return db.licensingLicenseDevice.count({ where: { ip_hash: { not: null }, createdAt: { lt: cutoff } } });
    case 'retention.device-hash-anon':
      return db.licensingLicenseDevice.count({
        where: { device_hash: { not: { startsWith: 'anon' } }, license: { expiresAt: { lt: cutoff } } },
      });
  }
}

/** Executa 1 batch de UMA política e devolve quantos registros mudaram. */
export async function purgeRetention(
  db: RetentionDb,
  policy: RetentionJobName,
  now: Date = new Date(),
  batch: number = RETENTION_BATCH,
): Promise<number> {
  const cutoff = retentionCutoff(now, POLICY_DAYS[policy]);
  switch (policy) {
    case 'retention.outbox-purge': {
      let total = 0;
      for (const model of OUTBOX_MODELS) {
        const rows = await outbox(db, model).findMany({
          where: { published: true, occurredAt: { lt: cutoff } },
          select: { id: true },
          take: batch,
          orderBy: { occurredAt: 'asc' },
        });
        if (rows.length === 0) continue;
        const out = await outbox(db, model).deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
        total += out.count;
      }
      return total;
    }
    case 'retention.email-vars-anon': {
      const rows = await db.communicationsEmailMessage.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true, variables: true },
        take: batch,
      });
      const ids = rows.filter((r) => nonEmptyJson(r.variables)).map((r) => r.id);
      if (ids.length === 0) return 0;
      const out = await db.communicationsEmailMessage.updateMany({
        where: { id: { in: ids } },
        data: { variables: {} },
      });
      return out.count;
    }
    case 'retention.session-purge': {
      const rows = await db.authAuthSession.findMany({
        where: { expires_at: { lt: cutoff } },
        select: { id: true },
        take: batch,
      });
      if (rows.length === 0) return 0;
      const out = await db.authAuthSession.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      return out.count;
    }
    case 'retention.ip-hash-purge': {
      const rows = await db.licensingLicenseDevice.findMany({
        where: { ip_hash: { not: null }, createdAt: { lt: cutoff } },
        select: { id: true },
        take: batch,
      });
      if (rows.length === 0) return 0;
      const out = await db.licensingLicenseDevice.updateMany({
        where: { id: { in: rows.map((r) => r.id) } },
        data: { ip_hash: null },
      });
      return out.count;
    }
    case 'retention.device-hash-anon': {
      const rows = await db.licensingLicenseDevice.findMany({
        where: { device_hash: { not: { startsWith: 'anon' } }, license: { expiresAt: { lt: cutoff } } },
        select: { id: true },
        take: batch,
      });
      // Valor único por linha: (licenseId, device_hash) é UNIQUE.
      for (const r of rows) {
        await db.licensingLicenseDevice.update({ where: { id: r.id }, data: { device_hash: `anon:${r.id}` } });
      }
      return rows.length;
    }
  }
}

const POLICY_METRIC: Record<RetentionJobName, 'retention.outbox.purged' | 'retention.email_vars.anonymized' | 'retention.session.purged' | 'retention.ip_hash.purged' | 'retention.device_hash.anonymized'> = {
  'retention.outbox-purge': 'retention.outbox.purged',
  'retention.email-vars-anon': 'retention.email_vars.anonymized',
  'retention.session-purge': 'retention.session.purged',
  'retention.ip-hash-purge': 'retention.ip_hash.purged',
  'retention.device-hash-anon': 'retention.device_hash.anonymized',
};

/**
 * Executa UMA política. `dryRun: true` (default) conta elegíveis sem mutar;
 * `dryRun: false` executa 1 batch (idempotente no próximo tick).
 */
export async function runRetentionPolicy(
  db: RetentionDb,
  metrics: RetentionMetrics,
  policy: RetentionJobName,
  opts: { dryRun?: boolean; now?: Date; batch?: number } = {},
): Promise<RetentionPolicyResult> {
  const dryRun = opts.dryRun ?? true;
  const now = opts.now ?? new Date();
  const cutoff = retentionCutoff(now, POLICY_DAYS[policy]).toISOString();
  if (dryRun) {
    const count = await countRetention(db, policy, now);
    metrics.inc('retention.dry_run');
    return { policy, dryRun: true, count, cutoff };
  }
  const count = await purgeRetention(db, policy, now, opts.batch ?? RETENTION_BATCH);
  metrics.inc(POLICY_METRIC[policy], count);
  return { policy, dryRun: false, count, cutoff };
}
