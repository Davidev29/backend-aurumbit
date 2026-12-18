import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';

// Notificações in-system do financeiro (sino do terminal administrativo).
// Idempotência (PROJECT.md §5): `UNIQUE(eventId)` — replay do mesmo evento
// retorna a linha existente sem duplicar. Leitura/marcação escopadas por
// orgId (WHERE orgId). Sem PII além do já operacional (título/corpo sem
// código de barras integral — só máscara).

export type FinanceNotificationSeverity = 'INFO' | 'WARN' | 'ERROR';

export interface FinanceNotification {
  id: string;
  orgId: string;
  eventId: string;
  kind: string;
  title: string;
  body: string;
  severity: FinanceNotificationSeverity;
  read: boolean;
  createdAt: unknown;
}

const NOTIF_SELECT = {
  id: true,
  orgId: true,
  eventId: true,
  kind: true,
  title: true,
  body: true,
  severity: true,
  read: true,
  createdAt: true,
} satisfies Prisma.FinanceFinanceNotificationSelect;

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

@Injectable()
export class FinanceNotificationsService {
  private readonly logger = new Logger(FinanceNotificationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Registra a notificação. Idempotente por eventId:
   * conflito de UNIQUE(eventId) → replay retorna a existente.
   */
  async notify(input: {
    orgId: string;
    eventId?: string;
    kind: string;
    title: string;
    body: string;
    severity?: FinanceNotificationSeverity;
  }): Promise<FinanceNotification> {
    const eventId = input.eventId ?? randomUUID();
    try {
      const row = await this.prisma.financeFinanceNotification.create({
        data: {
          id: randomUUID(),
          orgId: input.orgId,
          eventId,
          kind: input.kind,
          title: input.title,
          body: input.body,
          severity: input.severity ?? 'INFO',
        },
        select: NOTIF_SELECT,
      });
      return row as unknown as FinanceNotification;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
    const existing = await this.prisma.financeFinanceNotification.findFirst({
      where: { eventId, orgId: input.orgId },
      select: NOTIF_SELECT,
    });
    return existing as unknown as FinanceNotification;
  }

  async list(orgId: string, opts: { unreadOnly?: boolean; limit?: number } = {}): Promise<{
    data: FinanceNotification[];
    unread: number;
  }> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const [rows, unread] = await Promise.all([
      this.prisma.financeFinanceNotification.findMany({
        where: { orgId, ...(opts.unreadOnly ? { read: false } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        select: NOTIF_SELECT,
      }),
      this.prisma.financeFinanceNotification.count({ where: { orgId, read: false } }),
    ]);
    return { data: rows as unknown as FinanceNotification[], unread };
  }

  /** Marca como lida (idempotente: já lida → retorna a linha). */
  async markRead(orgId: string, id: string): Promise<FinanceNotification | null> {
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.financeFinanceNotification.updateMany({
        where: { id, orgId },
        data: { read: true },
      });
      return tx.financeFinanceNotification.findFirst({
        where: { id, orgId },
        select: NOTIF_SELECT,
      });
    });
    return (row as unknown as FinanceNotification) ?? null;
  }
}
