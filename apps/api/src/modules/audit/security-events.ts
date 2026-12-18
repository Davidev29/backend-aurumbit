import { Prisma, PrismaClient } from '@prisma/client';

// Helper de trilha de segurança (E7): escrita em `AuditSecurityEvent`.
// - SÓ INSERT (append-only).
// - Fire-and-forget seguro: sink ausente → no-op; falha de INSERT →
//   engolida (NUNCA quebra guards/decisões dos chamadores — usar `void`).
// - metadata por allowlist estrita (sem PII): nada de e-mail, IP cru,
//   chave/token/senha, appInstanceId ou hashes de busca.

/** Vocabulário fechado (CHECK no DDL — manter os 6 em sincronia). */
export const SECURITY_EVENT_TYPES = [
  'LOGIN_FAILED',
  'MFA_FAILED',
  'TOKEN_ROTATED',
  'DEVICE_BLOCKED',
  'CLONE_SUSPECT',
  'KEY_REVEALED',
] as const;

export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

export interface SecurityEventInput {
  type: SecurityEventType;
  actorId?: string;
  entity?: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
}

/** Sink mínimo da trilha (Prisma no runtime; fake nos testes). */
export interface SecurityEventSink {
  write(input: {
    type: SecurityEventType;
    actorId?: string | null;
    entity?: string | null;
    entityId?: string | null;
    metadata: Record<string, unknown>;
  }): Promise<void>;
}

// Allowlist estrita: tudo fora daqui é descartado antes de persistir.
// Operacionais opacos + correlação — sem PII, sem segredo, sem localização.
const SAFE_SECURITY_METADATA_KEYS = new Set([
  'reason', // ex.: INVALID_CREDENTIALS, ACCOUNT_LOCKED, REUSE_DETECTED, ROTATED
  'reasons', // ex.: ['ctr-rollback', 'impossible-travel'] (sinais de clone)
  'keyMasked', // máscara de exibição (nunca plaintext/hash/cifra)
  'device_hash', // HMAC opaco (nunca hardware cru/appInstanceId)
  'familyId', // família de refresh (opaca; rotação/reuso)
  'correlationId', // correlação ponta-a-ponta (REQUIREMENTS §4)
]);

/** Redige metadata para o mínimo auditável (allowlist; sem PII). */
export function sanitizeSecurityMetadata(
  input?: Record<string, unknown>,
): Record<string, unknown> {
  if (!input || typeof input !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SAFE_SECURITY_METADATA_KEYS.has(k)) out[k] = v;
  }
  return out;
}

export function isSecurityEventType(v: unknown): v is SecurityEventType {
  return (
    typeof v === 'string' &&
    (SECURITY_EVENT_TYPES as readonly string[]).includes(v)
  );
}

let defaultSink: SecurityEventSink | undefined;
let defaultSinkAttempted = false;

/**
 * Sink lazy do banco SQLite (`DATABASE_URL_SQLITE`). Sem env/erro ao abrir →
 * undefined (emit vira no-op). Chamadores passam o retorno direto p/
 * `emitSecurityEvent`.
 */
export function getSecurityEventSink(): SecurityEventSink | undefined {
  if (defaultSinkAttempted) return defaultSink;
  defaultSinkAttempted = true;
  try {
    const prisma = new PrismaClient();
    defaultSink = {
      write: async (input) => {
        await prisma.auditSecurityEvent.create({
          data: {
            type: input.type,
            actorId: input.actorId ?? null,
            entity: input.entity ?? null,
            entityId: input.entityId ?? null,
            metadata: input.metadata as Prisma.InputJsonValue,
          },
        });
      },
    };
  } catch {
    defaultSink = undefined;
  }
  return defaultSink;
}

/** Uso em testes p/ resetar/injetar o sink padrão. */
export function __setSecurityEventSinkForTests(
  sink: SecurityEventSink | undefined,
): void {
  defaultSink = sink;
  defaultSinkAttempted = true;
}

/**
 * Persiste UM evento de segurança. SÓ INSERT em `AuditSecurityEvent`.
 * - Tipo fora do vocabulário → throw (erro de programador, fail-fast).
 * - Sink ausente ou INSERT falhou → resolve sem throw (a trilha nunca pode
 *   mudar a decisão do fluxo chamador: login/refresh/reveal seguem iguais).
 */
export async function emitSecurityEvent(
  sink: SecurityEventSink | null | undefined,
  input: SecurityEventInput,
): Promise<void> {
  if (!isSecurityEventType(input?.type)) {
    throw new Error(
      `security event type inválido: ${String((input as { type?: unknown } | undefined)?.type)}`,
    );
  }
  const active = sink ?? getSecurityEventSink();
  if (!active) return;
  const metadata = sanitizeSecurityMetadata(input.metadata);
  try {
    await active.write({
      type: input.type,
      actorId: input.actorId ?? null,
      entity: input.entity ?? null,
      entityId: input.entityId ?? null,
      metadata,
    });
  } catch {
    // Trilha best-effort: falha de auditoria nunca quebra o fluxo.
  }
}
