import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { maskEmail, recipientHash } from './email-address';
import { getTemplate } from './email-templates';

// Serviço de persistência do domínio communications (Fase 4).
// Persistência SQLite via Prisma (`CommunicationsEmailMessage`).
// Idempotência (PROJECT.md §5): `eventId` UNIQUE — replay do mesmo evento
// retorna a linha existente sem reenviar.
// LGPD: persiste só hash + máscara do destinatário e vars REDIGIDAS.

const SECRET_VAR_PATTERNS = ['token', 'secret', 'password', 'code', 'otp', 'pin', 'key_enc', 'licensekey'];

export function redactEmailVars(vars: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(vars)) {
    const low = k.toLowerCase();
    out[k] = SECRET_VAR_PATTERNS.some((p) => low.includes(p)) ? '[REDACTED]' : v;
  }
  return out;
}

export type EmailRowStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'BOUNCED' | 'COMPLAINED';

export interface EmailRow {
  id: string;
  eventId: string;
  correlationId: string | null;
  recipientHash: string;
  recipientMasked: string;
  template: string;
  templateVersion: string;
  resendId: string | null;
  status: EmailRowStatus;
  attempts: number;
  lastError: string | null;
}

const ROW_SELECT = {
  id: true,
  eventId: true,
  correlationId: true,
  recipientHash: true,
  recipientMasked: true,
  template: true,
  templateVersion: true,
  resendId: true,
  status: true,
  attempts: true,
  lastError: true,
} as const;

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

export interface RequestEmailInput {
  eventId: string;
  correlationId?: string;
  to: string;
  template: string;
  templateVersion?: string;
  vars: Record<string, unknown>;
}

@Injectable()
export class EmailService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Registra a intenção de envio. Upsert idempotente por `eventId`:
   * - inseriu → `{ inserted: true }` (worker prossegue p/ o envio);
   * - conflito → `{ inserted: false, status }` (replay: NÃO reenvia; se o
   *   status já for terminal SENT, o worker retorna `duplicate`).
   * Template/versão desconhecidos ou fora de escopo → throw (poison).
   */
  async requestEmail(input: RequestEmailInput): Promise<{ inserted: boolean; status: EmailRowStatus }> {
    if (!input.eventId || input.eventId.length < 8) throw new Error('eventId inválido (mín. 8 chars).');
    if (!input.to || !input.to.includes('@')) throw new Error('destinatário inválido.');
    const version = input.templateVersion ?? 'v1';
    getTemplate(input.template, version); // valida escopo + versão (throw = poison)
    try {
      const row = await this.prisma.communicationsEmailMessage.create({
        data: {
          eventId: input.eventId,
          correlationId: input.correlationId ?? null,
          recipientHash: recipientHash(input.to),
          recipientMasked: maskEmail(input.to),
          template: input.template,
          templateVersion: version,
          status: 'QUEUED',
          variables: redactEmailVars(input.vars ?? {}) as object,
        },
        select: { status: true },
      });
      return { inserted: true, status: row.status };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const existing = await this.getByEventId(input.eventId);
      return { inserted: false, status: existing?.status ?? 'QUEUED' };
    }
  }

  async getByEventId(eventId: string): Promise<EmailRow | null> {
    return (await this.prisma.communicationsEmailMessage.findUnique({
      where: { eventId },
      select: ROW_SELECT,
    })) as EmailRow | null;
  }

  async getByResendId(resendId: string): Promise<EmailRow | null> {
    return (await this.prisma.communicationsEmailMessage.findUnique({
      where: { resendId },
      select: ROW_SELECT,
    })) as EmailRow | null;
  }

  /** Marca SENDING (conta tentativa). Retorna false se já saiu de QUEUED/FAILED. */
  async markSending(eventId: string): Promise<boolean> {
    const out = await this.prisma.communicationsEmailMessage.updateMany({
      where: { eventId, status: { in: ['QUEUED', 'FAILED'] } },
      data: { status: 'SENDING', attempts: { increment: 1 } },
    });
    return out.count > 0;
  }

  async markSent(eventId: string, resendId: string): Promise<void> {
    await this.prisma.communicationsEmailMessage.updateMany({
      where: { eventId },
      data: { status: 'SENT', resendId, sentAt: new Date() },
    });
  }

  async markFailed(eventId: string, error: string): Promise<void> {
    await this.prisma.communicationsEmailMessage.updateMany({
      where: { eventId },
      data: { status: 'FAILED', lastError: error.slice(0, 500) },
    });
  }

  /**
   * Dedupe do webhook Resend por id do evento (`WebhookReceipt.externalId`).
   * Retorna `{ inserted: false }` quando o webhook já foi processado
   * (controller responde 200 duplicate, sem reaplicar).
   */
  async recordWebhookReceipt(input: { externalId: string; emailId?: string; type: string }): Promise<{ inserted: boolean }> {
    try {
      await this.prisma.communicationsWebhookReceipt.create({
        data: {
          provider: 'resend',
          externalId: input.externalId,
          emailId: input.emailId ?? null,
          type: input.type,
        },
        select: { id: true },
      });
      return { inserted: true };
    } catch (e) {
      if (isUniqueViolation(e)) return { inserted: false };
      throw e;
    }
  }

  /**
   * Aplica o status vindo do webhook Resend, sem regredir terminal:
   * - BOUNCED/COMPLAINED: aplica salvo se já for o próprio valor;
   * - SENT (delivered): só sai de QUEUED/SENDING/FAILED (nunca regride
   *   BOUNCED/COMPLAINED já aplicados).
   */
  async applyResendStatus(
    resendId: string,
    status: 'SENT' | 'BOUNCED' | 'COMPLAINED',
  ): Promise<{ found: boolean; updated: boolean; previous?: EmailRowStatus }> {
    const current = await this.getByResendId(resendId);
    if (!current) return { found: false, updated: false };
    const terminal: EmailRowStatus[] = ['BOUNCED', 'COMPLAINED'];
    if (status === 'SENT' && (terminal.includes(current.status) || current.status === 'SENT')) {
      return { found: true, updated: false, previous: current.status };
    }
    if ((status === 'BOUNCED' || status === 'COMPLAINED') && current.status === status) {
      return { found: true, updated: false, previous: current.status };
    }
    await this.prisma.communicationsEmailMessage.updateMany({
      where: { resendId },
      data: { status },
    });
    return { found: true, updated: true, previous: current.status };
  }
}
