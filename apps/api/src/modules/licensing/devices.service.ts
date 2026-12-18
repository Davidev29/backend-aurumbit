import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { emitSecurityEvent, getSecurityEventSink } from '../audit/security-events';
import { detectCloneSuspect } from './clone-policy';
import { computeDeviceHash, decryptLabel, encryptLabel, hashIp, isValidDeviceHash, maskIp24, normalizeIp } from './device-hash';

// Serviço de devices da licença (Fase 3, PROJECT.md §§1/4, REQUIREMENTS.md §2).
// Enforcement do limite no backend com COUNT dentro da transação Prisma/SQLite
// (o escritor é serializado pelo banco; a leitura da licença acontece na mesma
// transação do COUNT/INSERT).
// Retenção (PROJECT.md §4): vida da licença + 12 meses, depois anonimiza; unlink
// remove o vínculo (DELETE) mas preserva o hash na trilha (outbox DeviceUnlinked).

export const ROTATE_DUAL_ACCEPT_MS = 15 * 60_000; // janela de duplo-aceite: 15min
const DEFAULT_MAX_DEVICES = 3;

export type LicenseRow = {
  id: string;
  ownerType: string;
  ownerId: string;
  productId: string;
  planId: string | null;
  status: string;
  startsAt: Date | null;
  expiresAt: Date | null;
  graceUntil: Date | null;
  tokenVersion: number;
  maxDevices: number;
  features: unknown;
};

export type DeviceRow = {
  id: string;
  licenseId: string;
  device_hash: string;
  device_label_enc: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  ip_hint: string | null;
  ip_hash: string | null;
  status: string;
  cloned_suspect: boolean;
  cloned_evidence: Record<string, unknown> | null;
  rotated_to: string | null;
  rotate_expires_at: Date | null;
  last_ctr: number | null;
  last_country: string | null;
};

export type DeviceView = {
  device_hash: string;
  label: string | null;
  status: string;
  first_seen: Date;
  last_seen: Date;
  ip_hint: string | null;
  cloned_suspect: boolean;
};

export type OnlineDecision =
  | { allow: true; degraded: boolean; reason: 'ACTIVE' | 'LIFETIME' | 'GRACE' | 'DUAL_ACCEPT_ROTATE' }
  | {
      allow: false;
      degraded: false;
      reason:
        | 'REVOKED'
        | 'SUSPENDED'
        | 'EXPIRED'
        | 'LICENSE_NOT_FOUND'
        | 'LICENSE_INACTIVE'
        | 'UNKNOWN_DEVICE'
        | 'DEVICE_BLOCKED'
        | 'CLONE_SUSPECT'
        | 'ROTATED_EXPIRED';
    };

export class LicenseNotFoundError extends Error {
  readonly code = 'LICENSE_NOT_FOUND';
  constructor(licenseId: string) {
    super(`license ${licenseId} não encontrada`);
  }
}

export class DeviceLimitError extends Error {
  readonly code = 'DEVICE_LIMIT';
  readonly devices: DeviceView[];
  constructor(devices: DeviceView[], max: number) {
    super(`limite de ${max} devices atingido`);
    this.devices = devices;
  }
}

export class DeviceConflictError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function isNotFound(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025';
}

function mapLicense(r: object): LicenseRow {
  const x = r as Record<string, unknown>;
  return {
    id: String(x.id),
    ownerType: typeof x.ownerType === 'string' && x.ownerType ? x.ownerType : 'CUSTOMER',
    ownerId: String(x.ownerId),
    productId: String(x.productId),
    planId: (x.planId as string | null) ?? null,
    status: String(x.status),
    startsAt: (x.startsAt as Date | null) ?? null,
    expiresAt: (x.expiresAt as Date | null) ?? null,
    graceUntil: (x.graceUntil as Date | null) ?? null,
    tokenVersion: Number(x.tokenVersion ?? 1),
    maxDevices: Number(x.maxDevices ?? DEFAULT_MAX_DEVICES),
    features: x.features ?? null,
  };
}

function mapDevice(r: object): DeviceRow {
  const x = r as Record<string, unknown>;
  return {
    id: String(x.id),
    licenseId: String(x.licenseId),
    device_hash: String(x.device_hash),
    device_label_enc: (x.device_label_enc as string | null) ?? null,
    firstSeenAt: new Date(x.firstSeenAt as string),
    lastSeenAt: new Date(x.lastSeenAt as string),
    ip_hint: (x.ip_hint as string | null) ?? null,
    ip_hash: (x.ip_hash as string | null) ?? null,
    status: String(x.status ?? 'active'),
    cloned_suspect: Boolean(x.cloned_suspect ?? false),
    cloned_evidence: (x.cloned_evidence as Record<string, unknown> | null) ?? null,
    rotated_to: (x.rotated_to as string | null) ?? null,
    rotate_expires_at: x.rotate_expires_at ? new Date(x.rotate_expires_at as string) : null,
    last_ctr: (x.last_ctr as number | null) ?? null,
    last_country: (x.last_country as string | null) ?? null,
  };
}

export function toDeviceView(d: DeviceRow): DeviceView {
  let label: string | null = null;
  try {
    label = decryptLabel(d.device_label_enc);
  } catch {
    label = null;
  }
  return {
    device_hash: d.device_hash,
    label,
    status: d.status,
    first_seen: d.firstSeenAt,
    last_seen: d.lastSeenAt,
    ip_hint: d.ip_hint,
    cloned_suspect: d.cloned_suspect,
  };
}

function outboxId(): string {
  return randomUUID();
}

async function insertOutbox(
  tx: Prisma.TransactionClient,
  event: { aggregate: string; aggregateId: string; type: string; payload: Record<string, unknown> },
): Promise<void> {
  await tx.licensingOutboxEvent.create({
    data: {
      id: randomUUID(),
      eventId: outboxId(),
      aggregate: event.aggregate,
      aggregateId: event.aggregateId,
      type: event.type,
      payload: event.payload as Prisma.InputJsonValue,
    },
  });
}

// Segredo canônico: LICENSING_DEVICE_SECRET (mesmo de `device-hash.util.ts`);
// DEVICE_HMAC_SECRET/JWT_SECRET são fallbacks. Ausência em produção = fail-fast.
function deviceSecret(): string {
  const s =
    process.env.LICENSING_DEVICE_SECRET ?? process.env.DEVICE_HMAC_SECRET ?? process.env.JWT_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('LICENSING_DEVICE_SECRET ausente em produção (fail-fast).');
  }
  return 'test-only-device-secret';
}

function ipSalt(): string {
  const s =
    process.env.IP_HASH_SALT ?? process.env.LICENSING_DEVICE_SECRET ?? process.env.DEVICE_HMAC_SECRET ?? process.env.JWT_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('IP_HASH_SALT ausente em produção (fail-fast).');
  }
  return 'test-only-ip-salt';
}

@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  async getLicense(licenseId: string): Promise<LicenseRow | null> {
    const row = await this.prisma.licensingLicense.findUnique({ where: { id: licenseId } });
    return row ? mapLicense(row) : null;
  }

  async listDevices(licenseId: string): Promise<DeviceView[]> {
    const lic = await this.getLicense(licenseId);
    if (!lic) throw new LicenseNotFoundError(licenseId);
    const rows = await this.prisma.licensingLicenseDevice.findMany({
      where: { licenseId },
      orderBy: { firstSeenAt: 'asc' },
    });
    return rows.map((r) => toDeviceView(mapDevice(r)));
  }

  /** Resolve o hash: deriva do app_instance_id (preferido) ou valida o hash enviado. */
  resolveDeviceHash(licenseId: string, opts: { device_hash?: string; app_instance_id?: string }): string {
    if (opts.app_instance_id) return computeDeviceHash(deviceSecret(), licenseId, opts.app_instance_id);
    if (opts.device_hash && isValidDeviceHash(opts.device_hash)) return opts.device_hash;
    throw new DeviceConflictError('INVALID_DEVICE', 'informe app_instance_id ou device_hash hex 64');
  }

  private async withTx<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    // $transaction já faz ROLLBACK em erro e serializa o escritor no SQLite.
    return this.prisma.$transaction(fn);
  }

  async linkDevice(
    licenseId: string,
    opts: { device_hash?: string; app_instance_id?: string; label?: string; ip?: string },
    now = new Date(),
  ): Promise<{ device: DeviceView; created: boolean }> {
    const hash = this.resolveDeviceHash(licenseId, opts);
    return this.withTx(async (tx) => {
      const licRow = await tx.licensingLicense.findUnique({ where: { id: licenseId } });
      if (!licRow) throw new LicenseNotFoundError(licenseId);
      const lic = mapLicense(licRow);
      if (lic.status !== 'active') {
        throw new DeviceConflictError('LICENSE_INACTIVE', `license com status ${lic.status}`);
      }

      const existingRow = await tx.licensingLicenseDevice.findUnique({
        where: { licenseId_device_hash: { licenseId, device_hash: hash } },
      });
      if (existingRow) {
        const dev = mapDevice(existingRow);
        if (dev.status === 'active') return { device: toDeviceView(dev), created: false };
        if (dev.status === 'blocked') {
          throw new DeviceConflictError('DEVICE_BLOCKED', 'device bloqueado — contate o suporte');
        }
        // rotated/unlinked: segue para re-vincular como novo ciclo abaixo.
      }

      // Enforcement do limite: COUNT simples dentro da mesma transação.
      // No SQLite há um único escritor por vez e a transação Prisma é
      // serializada; a leitura da licença acima acontece na mesma tx.
      //
      // Chaves promo/bonificação (ownerType PROMO/GUEST): o limite conta
      // MÁQUINAS distintas (por IP), não instalações. Reativação vinda do
      // mesmo IP — mesmo com app_instance_id novo (reinstalação) — reafirma o
      // device da máquina sem consumir slot. Licenças pagas (CUSTOMER e demais)
      // mantêm o comportamento estrito por instalação.
      const machineIp = normalizeIp(opts.ip);
      if (machineIp && (lic.ownerType === 'PROMO' || lic.ownerType === 'GUEST')) {
        const rawIp = typeof opts.ip === 'string' ? opts.ip : null;
        const hashes: string[] = [];
        try {
          hashes.push(hashIp(machineIp, ipSalt()));
        } catch {
          /* sem salt: tenta só pelo hint */
        }
        if (rawIp && rawIp !== machineIp) {
          try {
            // Ponte p/ linhas gravadas antes da normalização (hash do IP cru).
            const legacy = hashIp(rawIp, ipSalt());
            if (!hashes.includes(legacy)) hashes.push(legacy);
          } catch {
            /* noop */
          }
        }
        const hint = maskIp24(machineIp);
        // Igualdade EXATA de IP (ip_hash): máquinas distintas na mesma sub-rede
        // (/24) NÃO podem se fundir — o limite conta IPs diferentes. O hint fica
        // só p/ suporte/detecção, nunca p/ agrupar.
        const sameIp =
          hashes.length > 0
            ? await tx.licensingLicenseDevice.findFirst({
                where: { licenseId, status: 'active', ip_hash: { in: hashes } },
                orderBy: { firstSeenAt: 'asc' },
              })
            : null;
        if (sameIp) {
          const prev = mapDevice(sameIp);
          // Reafirma o vínculo e cura ip_hash/ip_hint p/ o formato normalizado.
          const upd = await tx.licensingLicenseDevice.update({
            where: { id: prev.id },
            data: {
              lastSeenAt: now,
              ip_hash: hashes[0] ?? prev.ip_hash,
              ip_hint: hint ?? prev.ip_hint,
              device_label_enc: encryptLabel(opts.label) ?? prev.device_label_enc,
            },
          });
          const dev = mapDevice(upd);
          return { device: toDeviceView(dev), created: false };
        }
      }

      const activeCount = await tx.licensingLicenseDevice.count({
        where: { licenseId, status: 'active' },
      });
      const max = lic.maxDevices || DEFAULT_MAX_DEVICES;
      if (activeCount >= max && !existingRow) {
        const list = await tx.licensingLicenseDevice.findMany({
          where: { licenseId, status: 'active' },
          orderBy: { firstSeenAt: 'asc' },
        });
        throw new DeviceLimitError(
          list.map((r) => toDeviceView(mapDevice(r))),
          max,
        );
      }

      const normIp = normalizeIp(opts.ip);
      const ipHint = maskIp24(normIp ?? opts.ip);
      let ipHash: string | null = null;
      try {
        ipHash = normIp ? hashIp(normIp, ipSalt()) : null;
      } catch {
        ipHash = null;
      }
      const labelEnc = encryptLabel(opts.label);
      const dev = await tx.licensingLicenseDevice.upsert({
        where: { licenseId_device_hash: { licenseId, device_hash: hash } },
        create: {
          id: randomUUID(),
          licenseId,
          device_hash: hash,
          device_label_enc: labelEnc,
          firstSeenAt: now,
          lastSeenAt: now,
          ip_hint: ipHint,
          ip_hash: ipHash,
          status: 'active',
          cloned_suspect: false,
        },
        update: {
          status: 'active',
          lastSeenAt: now,
          device_label_enc: labelEnc ?? existingRow?.device_label_enc ?? null,
          ip_hint: ipHint ?? existingRow?.ip_hint ?? null,
        },
      });
      await insertOutbox(tx, {
        aggregate: 'LicenseDevice',
        aggregateId: licenseId,
        type: 'DeviceLinked.v1',
        payload: { licenseId, device_hash: hash, ip_hint: ipHint, at: now.toISOString() },
      });
      return { device: toDeviceView(mapDevice(dev)), created: true };
    });
  }

  /** Unlink: remove o vínculo (DELETE); o hash permanece na trilha via outbox. */
  async unlinkDevice(licenseId: string, deviceHash: string, now = new Date()): Promise<{ removed: boolean }> {
    return this.withTx(async (tx) => {
      const lic = await tx.licensingLicense.findUnique({ where: { id: licenseId }, select: { id: true } });
      if (!lic) throw new LicenseNotFoundError(licenseId);
      const del = await tx.licensingLicenseDevice.deleteMany({
        where: { licenseId, device_hash: deviceHash },
      });
      const removed = del.count > 0;
      await insertOutbox(tx, {
        aggregate: 'LicenseDevice',
        aggregateId: licenseId,
        type: 'DeviceUnlinked.v1',
        payload: { licenseId, device_hash: deviceHash, removed, at: now.toISOString() },
      });
      return { removed };
    });
  }

  /**
   * Rotate: marca o hash antigo como `rotated` (apontando p/ o novo) com janela
   * de 15min de duplo-aceite; cria o novo como `active`.
   */
  async rotateDevice(
    licenseId: string,
    opts: { oldHash: string; newHash: string; label?: string; ip?: string },
    now = new Date(),
  ): Promise<{ oldDevice: DeviceView; newDevice: DeviceView; dualAcceptUntil: Date }> {
    if (opts.oldHash === opts.newHash) {
      throw new DeviceConflictError('INVALID_ROTATE', 'hashes antigo e novo são iguais');
    }
    if (!isValidDeviceHash(opts.newHash)) {
      throw new DeviceConflictError('INVALID_DEVICE', 'new_device_hash deve ser hex de 64 chars');
    }
    return this.withTx(async (tx) => {
      const lic = await tx.licensingLicense.findUnique({ where: { id: licenseId }, select: { id: true } });
      if (!lic) throw new LicenseNotFoundError(licenseId);
      const oldRow = await tx.licensingLicenseDevice.findUnique({
        where: { licenseId_device_hash: { licenseId, device_hash: opts.oldHash } },
      });
      if (!oldRow) {
        throw new DeviceConflictError('UNKNOWN_DEVICE', 'hash antigo não vinculado a esta licença');
      }
      const old = mapDevice(oldRow);
      if (old.status === 'blocked') throw new DeviceConflictError('DEVICE_BLOCKED', 'device bloqueado');
      if (old.status === 'rotated') {
        throw new DeviceConflictError('ALREADY_ROTATED', 'hash antigo já rotacionado');
      }
      const dup = await tx.licensingLicenseDevice.findUnique({
        where: { licenseId_device_hash: { licenseId, device_hash: opts.newHash } },
        select: { id: true },
      });
      if (dup) {
        throw new DeviceConflictError('DEVICE_CONFLICT', 'novo hash já vinculado a esta licença');
      }
      const dualAcceptUntil = new Date(now.getTime() + ROTATE_DUAL_ACCEPT_MS);
      const ipHint = maskIp24(opts.ip ?? null);
      const ins = await tx.licensingLicenseDevice.create({
        data: {
          id: randomUUID(),
          licenseId,
          device_hash: opts.newHash,
          device_label_enc: encryptLabel(opts.label),
          firstSeenAt: now,
          lastSeenAt: now,
          ip_hint: ipHint,
          status: 'active',
          cloned_suspect: false,
        },
      });
      await tx.licensingLicenseDevice.update({
        where: { id: oldRow.id },
        data: { status: 'rotated', rotated_to: opts.newHash, rotate_expires_at: dualAcceptUntil },
      });
      await insertOutbox(tx, {
        aggregate: 'LicenseDevice',
        aggregateId: licenseId,
        type: 'DeviceRotated.v1',
        payload: {
          licenseId,
          old_device_hash: opts.oldHash,
          new_device_hash: opts.newHash,
          dual_accept_until: dualAcceptUntil.toISOString(),
          at: now.toISOString(),
        },
      });
      const oldView: DeviceView = { ...toDeviceView(old), status: 'rotated' };
      return {
        oldDevice: oldView,
        newDevice: toDeviceView(mapDevice(ins)),
        dualAcceptUntil,
      };
    });
  }

  async blockDevice(licenseId: string, deviceHash: string, reason: string, now = new Date()): Promise<DeviceView> {
    const view = await this.withTx(async (tx) => {
      const lic = await tx.licensingLicense.findUnique({ where: { id: licenseId }, select: { id: true } });
      if (!lic) throw new LicenseNotFoundError(licenseId);
      let upd;
      try {
        upd = await tx.licensingLicenseDevice.update({
          where: { licenseId_device_hash: { licenseId, device_hash: deviceHash } },
          data: { status: 'blocked', lastSeenAt: now },
        });
      } catch (e) {
        if (isNotFound(e)) throw new DeviceConflictError('UNKNOWN_DEVICE', 'device não vinculado');
        throw e;
      }
      await insertOutbox(tx, {
        aggregate: 'LicenseDevice',
        aggregateId: licenseId,
        type: 'DeviceBlocked.v1',
        payload: { licenseId, device_hash: deviceHash, reason, at: now.toISOString() },
      });
      return toDeviceView(mapDevice(upd));
    });
    // E7 (Fase 9): bloqueio efetivado — trilha best-effort (fora da tx; decisão inalterada).
    void emitSecurityEvent(getSecurityEventSink(), {
      type: 'DEVICE_BLOCKED',
      entity: 'license',
      entityId: licenseId,
      metadata: { device_hash: deviceHash, reason },
    });
    return view;
  }

  /**
   * Validação online (server-side): vigência (PROJECT.md §1) + vínculo do device
   * + detecção de clone. Marca `cloned_suspect` + outbox `DeviceCloneSuspected.v1`
   * e nega com CLONE_SUSPECT quando algum sinal dispara.
   */
  async validateOnline(
    licenseId: string,
    sighting: { deviceHash: string; ip?: string; country?: string; tokenIatS?: number; ctr?: number },
    now = new Date(),
  ): Promise<OnlineDecision & { device?: DeviceView }> {
    const lic = await this.getLicense(licenseId);
    if (!lic) return { allow: false, degraded: false, reason: 'LICENSE_NOT_FOUND' };
    if (lic.status === 'revoked') return { allow: false, degraded: false, reason: 'REVOKED' };
    if (lic.status === 'suspended') return { allow: false, degraded: false, reason: 'SUSPENDED' };
    if (lic.status !== 'active') return { allow: false, degraded: false, reason: 'LICENSE_INACTIVE' };

    const nowMs = now.getTime();
    const expMs = lic.expiresAt ? lic.expiresAt.getTime() : null;
    const graceMs = lic.graceUntil ? lic.graceUntil.getTime() : null;
    let degraded = false;
    if (expMs !== null) {
      if (nowMs > expMs) {
        if (graceMs === null || nowMs > graceMs) {
          return { allow: false, degraded: false, reason: 'EXPIRED' };
        }
        degraded = true;
      }
    }

    return this.withTx(async (tx) => {
      const devRow = await tx.licensingLicenseDevice.findUnique({
        where: { licenseId_device_hash: { licenseId, device_hash: sighting.deviceHash } },
      });
      if (!devRow) {
        return { allow: false, degraded: false, reason: 'UNKNOWN_DEVICE' };
      }
      const dev = mapDevice(devRow);
      if (dev.status === 'blocked') return { allow: false, degraded: false, reason: 'DEVICE_BLOCKED' };
      if (dev.cloned_suspect) return { allow: false, degraded: false, reason: 'CLONE_SUSPECT' };
      if (dev.status === 'rotated') {
        const until = dev.rotate_expires_at ? dev.rotate_expires_at.getTime() : 0;
        if (nowMs > until) return { allow: false, degraded: false, reason: 'ROTATED_EXPIRED' };
      }
      if (dev.status !== 'active' && dev.status !== 'rotated') {
        return { allow: false, degraded: false, reason: 'UNKNOWN_DEVICE' };
      }

      const verdict = detectCloneSuspect(
        { lastSeenAt: dev.lastSeenAt, lastCountry: dev.last_country, lastCtr: dev.last_ctr },
        { at: now, country: sighting.country ?? null, tokenIatS: sighting.tokenIatS ?? null, ctr: sighting.ctr ?? null },
        now,
      );
      const ipHint = maskIp24(sighting.ip ?? null);
      const evidence = {
        ...(dev.cloned_evidence ?? {}),
        lastSignals: verdict.evidence,
        sightings: [
          ...((dev.cloned_evidence as Record<string, unknown> | null)?.['sightings'] as unknown[] ?? []).slice(-4),
          { at: now.toISOString(), ip_hint: ipHint, country: sighting.country ?? null },
        ],
      };
      if (verdict.suspect) {
        await tx.licensingLicenseDevice.update({
          where: { id: devRow.id },
          data: {
            cloned_suspect: true,
            cloned_evidence: { reasons: verdict.reasons, ...evidence } as Prisma.InputJsonValue,
          },
        });
        await insertOutbox(tx, {
          aggregate: 'LicenseDevice',
          aggregateId: licenseId,
          type: 'DeviceCloneSuspected.v1',
          payload: {
            licenseId,
            device_hash: sighting.deviceHash,
            reasons: verdict.reasons,
            evidence: verdict.evidence,
            at: now.toISOString(),
          },
        });
        // E7 (Fase 9): clone suspeito — trilha best-effort (só sinais; decisão inalterada).
        void emitSecurityEvent(getSecurityEventSink(), {
          type: 'CLONE_SUSPECT',
          entity: 'license',
          entityId: licenseId,
          metadata: { device_hash: sighting.deviceHash, reasons: verdict.reasons },
        });
        return { allow: false, degraded: false, reason: 'CLONE_SUSPECT' };
      }

      const nextCtr =
        typeof sighting.ctr === 'number' ? Math.max(sighting.ctr, dev.last_ctr ?? 0) : dev.last_ctr;
      await tx.licensingLicenseDevice.update({
        where: { id: devRow.id },
        data: {
          lastSeenAt: now,
          ip_hint: ipHint ?? dev.ip_hint,
          last_ctr: nextCtr,
          last_country: sighting.country ?? dev.last_country,
          cloned_evidence: evidence as Prisma.InputJsonValue,
        },
      });
      if (dev.status === 'rotated') {
        return { allow: true, degraded, reason: 'DUAL_ACCEPT_ROTATE' };
      }
      return { allow: true, degraded, reason: expMs === null ? 'LIFETIME' : degraded ? 'GRACE' : 'ACTIVE' };
    });
  }
}
