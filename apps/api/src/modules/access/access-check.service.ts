import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CheckDecision, EntitlementCandidate, evaluateCheck } from './access-policy';
import { CheckAccessCacheService } from './check-access-cache.service';
import { CheckAccessQueryDto } from './dto';

export type CheckResult = CheckDecision & { cached: boolean };

// Leitura quente (alvo p99 <50ms, REQUIREMENTS.md §2): 1 findMany por
// (owner, product, feature) + cache 60s. Batch limitado a 50 itens.
@Injectable()
export class AccessCheckService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CheckAccessCacheService,
  ) {}

  async check(q: CheckAccessQueryDto, now = new Date()): Promise<CheckResult> {
    const channel = q.channel === 'WEB' || q.channel === 'DESKTOP' ? q.channel : undefined;
    const key = CheckAccessCacheService.key(q.ownerType, q.ownerId, q.productId, q.featureCode, channel);
    const hit = await this.cache.get(key);
    if (hit) {
      return { ...(JSON.parse(hit) as CheckDecision), cached: true };
    }
    const rows = await this.prisma.accessEntitlement.findMany({
      where: {
        ownerType: q.ownerType,
        ownerId: q.ownerId,
        productId: q.productId,
        featureCode: q.featureCode,
      },
      select: {
        id: true,
        ownerType: true,
        ownerId: true,
        productId: true,
        featureCode: true,
        channel: true,
        origin: true,
        originId: true,
        priority: true,
        status: true,
        quotaValue: true,
        startsAt: true,
        expiresAt: true,
        graceUntil: true,
      },
    });
    const candidates: EntitlementCandidate[] = rows.map((r) => ({ ...r, channel: r.channel ?? 'BOTH' }));
    const decision = evaluateCheck(candidates, now, channel);
    await this.cache.set(key, JSON.stringify(decision));
    return { ...decision, cached: false };
  }

  async checkBatch(checks: CheckAccessQueryDto[], now = new Date()): Promise<CheckResult[]> {
    return Promise.all(checks.map((c) => this.check(c, now)));
  }
}
