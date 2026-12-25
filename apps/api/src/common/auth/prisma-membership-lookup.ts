import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { MembershipLookup, MembershipRecord } from './membership-lookup.port';

/**
 * Adaptador Prisma/SQLite p/ `MEMBERSHIP_LOOKUP` (OrganizationMembership
 * real). Default-deny: linha inexistente ou erro de leitura → null (nunca
 * autoriza). `identityId` é referência opaca ao `auth.UserIdentity.id`.
 */
@Injectable()
export class PrismaMembershipLookup implements MembershipLookup {
  constructor(private readonly prisma: PrismaService) {}

  async findMembership(organizationId: string, identityId: string): Promise<MembershipRecord | null> {
    const r = await this.prisma.customersOrganizationMembership
      .findUnique({ where: { organizationId_identityId: { organizationId, identityId } } })
      .catch(() => null);
    if (!r) return null;
    return {
      organizationId: r.organizationId,
      identityId: r.identityId,
      role: r.role as MembershipRecord['role'],
      status: String(r.status).toUpperCase() as MembershipRecord['status'],
    };
  }
}
