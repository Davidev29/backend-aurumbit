import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Leitura de `AuditAuditEvent` via Prisma/SQLite (só SELECT; a trilha segue
 * append-only — sem UPDATE/DELETE). Filtros: actor → actorId, resource →
 * entity, correlationId → metadata.correlationId, from/to → createdAt.
 * Paginação keyset por ("createdAt", id); cursor = id opaco.
 */
@Injectable()
export class AuditReadService {
  constructor(private readonly prisma: PrismaService) {}

  async listEvents(filters: {
    actor?: string;
    resource?: string;
    correlationId?: string;
    from?: string;
    to?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ data: unknown[]; meta: { nextCursor: string | null; limit: number } }> {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);

    const where: Prisma.AuditAuditEventWhereInput = {};
    if (filters.actor) where.actorId = filters.actor;
    if (filters.resource) where.entity = filters.resource;
    if (filters.correlationId) {
      where.metadata = { path: '$.correlationId', equals: filters.correlationId };
    }
    if (filters.from || filters.to) {
      where.createdAt = {
        ...(filters.from ? { gte: new Date(filters.from) } : {}),
        ...(filters.to ? { lte: new Date(filters.to) } : {}),
      };
    }

    if (filters.cursor) {
      const anchor = await this.prisma.auditAuditEvent.findUnique({
        where: { id: filters.cursor },
        select: { createdAt: true, id: true },
      });
      // Cursor desconhecido → ignora (começa do início; documentado).
      if (anchor) {
        where.AND = [
          {
            OR: [
              { createdAt: { gt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { gt: anchor.id } },
            ],
          },
        ];
      }
    }

    const rows = await this.prisma.auditAuditEvent.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: {
        id: true,
        actorId: true,
        action: true,
        entity: true,
        entityId: true,
        metadata: true,
        createdAt: true,
      },
    });

    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    return {
      data,
      meta: { nextCursor: hasMore && data.length > 0 ? data[data.length - 1]!.id : null, limit },
    };
  }
}
