// Sync Licensing → Access (Fase 3). Consumidor idempotente de `licensing.*.v1`.
// - Dedupe primeiro: cria o evento em `AccessOutboxEvent` com
//   eventId=envelope.eventId (UNIQUE). Replay → { duplicate: true },
//   sem reescrever entitlement nem reemitir.
// - Upsert de Entitlement origin=LICENSE/priority 30 via UNIQUE 6-col; o
//   update nunca regride REVOKED (fora de ordem não reativa terminal).
// - Invalida cache `access:{owner}:{product}:{feature}` (+ chave canônica).
// - `executeCascade` aplica o plano puro de planRevocationCascade nas duas
//   pontas (access + licensing) no MESMO banco SQLite, com bump de
//   token_version.

import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { accessCacheKeys } from './evaluator.transitions';
import {
  CascadeInput,
  LicenseEntitlementUpsert,
  entitlementUpsertsFor,
  featureCodesFor,
  parseLicenseEnvelope,
  planRevocationCascade,
} from './sync.transitions';

export interface CacheInvalidator {
  invalidate(keys: string[]): Promise<number>;
}

/**
 * Invalidação de cache: o cache do check-access é por processo e
 * expira em 60s. Este invalidator é no-op explícito (nunca fonte definitiva);
 * a invalidação real por chave virá pelo outbox access.* quando o relay ligar.
 */
export class MemoryCacheInvalidator implements CacheInvalidator {
  async invalidate(_keys: string[]): Promise<number> {
    return 0;
  }
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

export type HandleResult =
  | { duplicate: true; eventId: string }
  | { duplicate: false; eventId: string; kind: string; entitlements: string[]; invalidated: string[]; outbox: boolean; noop?: string };

const ENTITLEMENT_KEY = (u: LicenseEntitlementUpsert) => ({
  ownerType: u.ownerType,
  ownerId: u.ownerId,
  productId: u.productId,
  featureCode: u.featureCode,
  origin: u.origin,
  originId: u.originId,
});

@Injectable()
export class LicensingSyncService {
  private readonly log = new Logger(LicensingSyncService.name);
  private cache: CacheInvalidator = new MemoryCacheInvalidator();

  constructor(private readonly prisma: PrismaService) {}

  withCache(cache: CacheInvalidator): this {
    this.cache = cache;
    return this;
  }

  async handleEnvelope(raw: unknown, now: Date = new Date()): Promise<HandleResult> {
    const parsed = parseLicenseEnvelope(raw);
    if (!parsed.ok) {
      this.log.warn(`sync descartado: ${parsed.errors.join('; ')}`);
      return { duplicate: false, eventId: 'desconhecido', kind: 'invalid', entitlements: [], invalidated: [], outbox: false, noop: parsed.errors.join('; ') };
    }
    const { envelope, kind } = parsed;

    // 1. Guarda de idempotência: replay do mesmo eventId não duplica nada.
    try {
      await this.prisma.accessOutboxEvent.create({
        data: {
          eventId: envelope.eventId,
          aggregate: 'license_sync',
          aggregateId: String(envelope.payload.licenseId ?? envelope.eventId),
          type: 'licensing.sync.consumed.v1',
          payload: { topic: envelope.topic, version: envelope.version },
          occurredAt: new Date(envelope.occurredAt),
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) return { duplicate: true, eventId: envelope.eventId };
      throw e;
    }

    // 2. Aplica efeito.
    const upserts = entitlementUpsertsFor(envelope, kind, now);
    const entitlementIds: string[] = [];
    if (upserts) {
      for (const u of upserts) {
        if (u.status === 'REVOKED' || u.status === 'SUSPENDED') {
          await this.applyTerminalLike(u);
        } else {
          const id = await this.upsertLicenseEntitlement(u);
          if (id) entitlementIds.push(id);
        }
      }
    }

    // 3. Espelho no outbox access (replay-safe: eventId derivado determinístico).
    let outbox = false;
    if (upserts || kind === 'clone-suspect') {
      try {
        await this.prisma.accessOutboxEvent.create({
          data: {
            eventId: `${envelope.eventId}:access`,
            aggregate: 'entitlement',
            aggregateId: String(envelope.payload.licenseId),
            type: 'access.entitlement.updated.v1',
            payload: {
              topic: envelope.topic,
              kind,
              licenseId: envelope.payload.licenseId,
              upserts,
            } as unknown as Prisma.InputJsonValue,
            occurredAt: new Date(envelope.occurredAt),
          },
        });
        outbox = true;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }

    // 4. Invalida cache (best-effort; chaves retornadas p/ observabilidade/teste).
    const invalidated = await this.invalidateForEnvelope(envelope.payload);
    return { duplicate: false, eventId: envelope.eventId, kind, entitlements: entitlementIds, invalidated, outbox };
  }

  private async upsertLicenseEntitlement(u: LicenseEntitlementUpsert): Promise<string | null> {
    // Read-then-write na mesma transação: SQLite serializa escritores e o
    // status REVOKED nunca é sobrescrito (fora de ordem não reativa terminal).
    return this.prisma.$transaction(async (tx) => {
      const key = ENTITLEMENT_KEY(u);
      const cur = await tx.accessEntitlement.findUnique({
        where: { ownerType_ownerId_productId_featureCode_origin_originId: key },
        select: { status: true },
      });
      const status = cur?.status === 'REVOKED' ? 'REVOKED' : u.status;
      const row = await tx.accessEntitlement.upsert({
        where: { ownerType_ownerId_productId_featureCode_origin_originId: key },
        create: {
          ...key,
          channel: u.channel,
          priority: u.priority,
          status: u.status,
          startsAt: u.startsAt ? new Date(u.startsAt) : null,
          expiresAt: u.expiresAt ? new Date(u.expiresAt) : null,
          graceUntil: u.graceUntil ? new Date(u.graceUntil) : null,
        },
        update: {
          status,
          priority: u.priority,
          channel: u.channel,
          startsAt: u.startsAt ? new Date(u.startsAt) : null,
          expiresAt: u.expiresAt ? new Date(u.expiresAt) : null,
          graceUntil: u.graceUntil ? new Date(u.graceUntil) : null,
        },
        select: { id: true },
      });
      return row.id;
    });
  }

  private async applyTerminalLike(u: LicenseEntitlementUpsert): Promise<void> {
    // REVOKED: aplica sobre qualquer estado não-terminal. SUSPENDED: só sobre
    // ACTIVE/GRACE/SUSPENDED (nunca congela um EXPIRED nem toca REVOKED).
    const allowed =
      u.status === 'REVOKED'
        ? { status: { not: 'REVOKED' } }
        : { status: { in: ['ACTIVE', 'GRACE', 'SUSPENDED'] } };
    await this.prisma.accessEntitlement.updateMany({
      where: { ...ENTITLEMENT_KEY(u), ...allowed },
      data: {
        status: u.status,
        ...(u.expiresAt ? { expiresAt: new Date(u.expiresAt) } : {}),
        ...(u.graceUntil ? { graceUntil: new Date(u.graceUntil) } : {}),
      },
    });
  }

  private async invalidateForEnvelope(payload: Record<string, unknown>): Promise<string[]> {
    const ownerId = typeof payload.ownerId === 'string' ? payload.ownerId : null;
    const productId = typeof payload.productId === 'string' ? payload.productId : null;
    if (!ownerId || !productId) return [];
    const ownerType = typeof payload.ownerType === 'string' ? payload.ownerType : 'CUSTOMER';
    const { codes } = featureCodesFor(payload);
    const keys = codes.flatMap((f) => accessCacheKeys(ownerType, ownerId, productId, f));
    await this.cache.invalidate(keys);
    return keys;
  }

  /**
   * Cascata Contract cancel → Item → Entitlement → License.
   * As duas pontas (access e licensing) vivem no mesmo banco SQLite: tudo roda
   * numa transação Prisma, com statements idempotentes.
   */
  async executeCascade(input: CascadeInput): Promise<{
    contract: string;
    itemsCancelled: number;
    entitlementsRevoked: number;
    license: { applied: number; tokenVersions: Record<string, number>; persisted: boolean };
    outboxEmitted: number;
    pendingLicensingOutbox: number;
  }> {
    const plan = planRevocationCascade(input);
    const tokenVersions: Record<string, number> = {};
    for (const o of plan.licenses.filter((l) => l.applied)) tokenVersions[o.id] = o.tokenVersion ?? 1;

    const out = await this.prisma.$transaction(async (tx) => {
      if (plan.contract.applied) {
        await tx.accessContract.updateMany({
          where: { id: input.contractId, status: { notIn: ['CANCELLED', 'EXPIRED'] } },
          data: { status: 'CANCELLED' },
        });
      }
      let itemsCancelled = 0;
      for (let i = 0; i < input.items.length; i++) {
        if (!plan.items[i].applied) continue;
        const r = await tx.accessContractItem.updateMany({
          where: { id: input.items[i].itemId, status: { notIn: ['CANCELLED', 'EXPIRED'] } },
          data: { status: 'CANCELLED' },
        });
        itemsCancelled += r.count;
      }
      let entitlementsRevoked = 0;
      for (let i = 0; i < input.items.length; i++) {
        if (plan.entitlements[i] && !plan.entitlements[i].applied) continue;
        const item = input.items[i];
        const r = await tx.accessEntitlement.updateMany({
          where: {
            ownerType: item.ownerType,
            ownerId: item.ownerId,
            productId: item.productId,
            featureCode: item.featureCode ?? '*',
            origin: 'LICENSE',
            originId: item.licenseId ?? item.itemId,
            status: { not: 'REVOKED' },
          },
          data: { status: 'REVOKED' },
        });
        entitlementsRevoked += r.count;
      }
      const changed =
        plan.contract.applied ||
        plan.items.some((i) => i.applied) ||
        plan.entitlements.some((e) => e.applied) ||
        plan.licenses.some((l) => l.applied);
      if (changed && input.reason && input.reason.length >= 1) {
        await tx.accessAccessAdjustment.create({
          data: {
            actor: input.actor,
            action: 'contract.cancel',
            targetType: 'CONTRACT',
            targetId: input.contractId,
            reason: input.reason,
          },
        });
      }

      let outboxEmitted = 0;
      for (const row of plan.outbox) {
        const exists =
          row.domain === 'access'
            ? await tx.accessOutboxEvent.findUnique({ where: { eventId: row.eventId }, select: { id: true } })
            : await tx.licensingOutboxEvent.findUnique({ where: { eventId: row.eventId }, select: { id: true } });
        if (exists) continue;
        if (row.domain === 'access') {
          await tx.accessOutboxEvent.create({
            data: {
              eventId: row.eventId,
              aggregate: row.aggregate,
              aggregateId: row.aggregateId,
              type: row.type,
              payload: row.payload as Prisma.InputJsonValue,
              occurredAt: new Date(row.occurredAt),
            },
          });
        } else {
          await tx.licensingOutboxEvent.create({
            data: {
              eventId: row.eventId,
              aggregate: row.aggregate,
              aggregateId: row.aggregateId,
              type: row.type,
              payload: row.payload as Prisma.InputJsonValue,
              occurredAt: new Date(row.occurredAt),
            },
          });
        }
        outboxEmitted += 1;
      }

      let applied = 0;
      for (const o of plan.licenses.filter((l) => l.applied)) {
        const r = await tx.licensingLicense.updateMany({
          where: { id: o.id, status: { not: 'REVOKED' } },
          data: { status: 'REVOKED' },
        });
        applied += r.count;
        // Só invalida tokens quando a revogação aconteceu de fato (replay não bumpa).
        if (r.count > 0) {
          await tx.licensingLicense.updateMany({ where: { id: o.id }, data: { tokenVersion: { increment: 1 } } });
        }
      }
      return { itemsCancelled, entitlementsRevoked, outboxEmitted, applied };
    });

    return {
      contract: plan.contract.to,
      itemsCancelled: out.itemsCancelled,
      entitlementsRevoked: out.entitlementsRevoked,
      license: { applied: out.applied, tokenVersions, persisted: true },
      outboxEmitted: out.outboxEmitted,
      pendingLicensingOutbox: 0,
    };
  }
}
