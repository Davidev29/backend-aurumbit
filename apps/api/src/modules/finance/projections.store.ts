/**
 * Projeções — snapshot store + registro de jobs (Fase 5).
 *
 * Chave do snapshot: (scope, refDate, premisesHash). `upsert` é
 * idempotente (recomputo concorrente / retry do worker não duplica).
 * Invalidação: remove snapshots cujo período sobrepõe o intervalo
 * (usada pelo recompute e pelo evento FinanceTransactionPosted).
 *
 * Persistência: `PrismaProjectionSnapshotStore` (PrismaService/SQLite,
 * model `FinanceProjectionSnapshot`). `InMemoryProjectionStore` segue
 * para testes e para o caminho hermético.
 *
 * NÃO recrie UNIQUE(scope): o core guarda UM snapshot por PERÍODO
 * (mesmo scope, refDates diferentes); o único índice válido é o composto
 * (scope, refDate, premisesHash). O marcador do sync (namespace
 * `global | org:<id>`) arbitra pela PK `id` (id determinístico), logo
 * segue íntegro.
 *
 * Jobs (polling do 202): registro em memória por instância; em
 * produção multi-instância o estado canônico é o job da fila
 * (`jobId = scope:ref:hash`) — TODO(Fase 6) ler o job na fila.
 */

import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { ProjectionSnapshot } from './projections.compute';

export interface StoredSnapshot extends ProjectionSnapshot {
  storedAt: string;
}

export type ProjectionJobStatus = 'pending' | 'done' | 'failed';

export interface ProjectionJob {
  jobId: string;
  scope: string;
  refDate: string;
  tz: string;
  premisesHash: string;
  status: ProjectionJobStatus;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectionSnapshotStore {
  find(scope: string, refDate: string, premisesHash: string): Promise<StoredSnapshot | null>;
  upsert(snap: ProjectionSnapshot): Promise<StoredSnapshot>;
  /** Remove snapshots com sobreposição ao intervalo; retorna removidos. */
  invalidateRange(startIso: string, endIso: string): Promise<number>;
}

export const PROJECTION_STORE = 'FINANCE_PROJECTION_STORE';

function keyOf(scope: string, refDate: string, premisesHash: string): string {
  return `${scope}:${refDate}:${premisesHash}`;
}

/**
 * `id` determinístico da linha (mesmos 3 inputs → mesmo id), para o
 * INSERT continuar idempotente em retry/recompute concorrente.
 *
 * O model `FinanceProjectionSnapshot` tem `id TEXT NOT NULL` como PK com
 * `@default(cuid())` — default *client-side* do Prisma, sem DEFAULT no
 * banco — então o INSERT precisa fornecer o valor, senão viola NOT NULL.
 */
export function snapshotIdOf(scope: string, refDate: string, premisesHash: string): string {
  return createHash('sha256').update(keyOf(scope, refDate, premisesHash)).digest('hex');
}

function overlaps(snapStart: string, snapEnd: string, startIso: string, endIso: string): boolean {
  return snapStart < endIso && snapEnd > startIso;
}

@Injectable()
export class InMemoryProjectionStore implements ProjectionSnapshotStore {
  private readonly snaps = new Map<string, StoredSnapshot>();

  async find(scope: string, refDate: string, premisesHash: string): Promise<StoredSnapshot | null> {
    return this.snaps.get(keyOf(scope, refDate, premisesHash)) ?? null;
  }

  async upsert(snap: ProjectionSnapshot): Promise<StoredSnapshot> {
    const stored: StoredSnapshot = { ...snap, storedAt: new Date().toISOString() };
    this.snaps.set(keyOf(snap.scope, snap.refDate, snap.premisesHash), stored);
    return stored;
  }

  async invalidateRange(startIso: string, endIso: string): Promise<number> {
    let removed = 0;
    for (const [k, s] of this.snaps) {
      if (overlaps(s.period.start, s.period.end, startIso, endIso)) {
        this.snaps.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    return this.snaps.size;
  }
}

/**
 * Adaptador Prisma (SQLite) do store: a tabela é o model
 * `FinanceProjectionSnapshot` do schema único — nada de DDL em runtime.
 */
export class PrismaProjectionSnapshotStore implements ProjectionSnapshotStore {
  constructor(private readonly prisma: PrismaService) {}

  async find(scope: string, refDate: string, premisesHash: string): Promise<StoredSnapshot | null> {
    const row = await this.prisma.financeProjectionSnapshot.findUnique({
      where: { scope_refDate_premisesHash: { scope, refDate, premisesHash } },
      select: { payload: true, storedAt: true, updatedAt: true },
    });
    if (!row) return null;
    const payload = row.payload as unknown as ProjectionSnapshot;
    const storedAt = row.storedAt ?? row.updatedAt ?? new Date(0);
    return { ...payload, storedAt: storedAt.toISOString() };
  }

  async upsert(snap: ProjectionSnapshot): Promise<StoredSnapshot> {
    const now = new Date();
    const payload = snap as unknown as Prisma.InputJsonValue;
    await this.prisma.financeProjectionSnapshot.upsert({
      where: {
        scope_refDate_premisesHash: {
          scope: snap.scope,
          refDate: snap.refDate,
          premisesHash: snap.premisesHash,
        },
      },
      create: {
        id: snapshotIdOf(snap.scope, snap.refDate, snap.premisesHash),
        scope: snap.scope,
        refDate: snap.refDate,
        premisesHash: snap.premisesHash,
        tz: snap.tz,
        periodStart: new Date(snap.period.start),
        periodEnd: new Date(snap.period.end),
        payload,
        storedAt: now,
      },
      update: {
        tz: snap.tz,
        periodStart: new Date(snap.period.start),
        periodEnd: new Date(snap.period.end),
        payload,
        storedAt: now,
      },
    });
    return { ...snap, storedAt: now.toISOString() };
  }

  async invalidateRange(startIso: string, endIso: string): Promise<number> {
    const out = await this.prisma.financeProjectionSnapshot.deleteMany({
      where: {
        periodStart: { lt: new Date(endIso) },
        periodEnd: { gt: new Date(startIso) },
      },
    });
    return out.count;
  }
}

export function createSnapshotStore(prisma: PrismaService): ProjectionSnapshotStore {
  return new PrismaProjectionSnapshotStore(prisma);
}

/** Registro de jobs p/ polling do 202 (em memória; ver nota no topo). */
@Injectable()
export class ProjectionJobRegistry {
  private readonly jobs = new Map<string, ProjectionJob>();

  markPending(job: Omit<ProjectionJob, 'status' | 'createdAt' | 'updatedAt'>): ProjectionJob {
    const now = new Date().toISOString();
    const existing = this.jobs.get(job.jobId);
    const entry: ProjectionJob = {
      ...job,
      status: 'pending',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    delete (entry as { error?: string }).error;
    this.jobs.set(job.jobId, entry);
    return entry;
  }

  markDone(jobId: string): void {
    const j = this.jobs.get(jobId);
    if (j) {
      j.status = 'done';
      j.updatedAt = new Date().toISOString();
    }
  }

  markFailed(jobId: string, error: string): void {
    const j = this.jobs.get(jobId);
    if (j) {
      j.status = 'failed';
      j.error = error.slice(0, 500);
      j.updatedAt = new Date().toISOString();
    }
  }

  get(jobId: string): ProjectionJob | null {
    return this.jobs.get(jobId) ?? null;
  }
}
