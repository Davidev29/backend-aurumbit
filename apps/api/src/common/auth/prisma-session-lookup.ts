import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthSessionStatus, SessionLookup, SessionRecord } from './session-lookup.port';

// Adaptador Prisma/SQLite p/ `SESSION_LOOKUP` (AuthAuthSession real).
// Sem banco configurado/linha inexistente, `findById` retorna null
// (default-deny) em vez de lançar.

@Injectable()
export class PrismaSessionLookup implements SessionLookup {
  constructor(private readonly prisma: PrismaService) {}

  async findById(sid: string): Promise<SessionRecord | null> {
    const r = await this.prisma.authAuthSession.findUnique({ where: { id: sid } });
    if (!r) return null;
    const status = String(r.status).toUpperCase();
    if (status !== 'ACTIVE' && status !== 'REVOKED' && status !== 'EXPIRED') return null;
    return {
      id: r.id,
      identityId: r.identity_id,
      status: status as AuthSessionStatus,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_reason ? new Date() : null,
    };
  }
}
