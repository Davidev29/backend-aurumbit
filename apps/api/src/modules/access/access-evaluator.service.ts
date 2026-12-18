import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { DatedCandidate, RowTransition, evaluateRow, summarizeTransitions } from './evaluator.transitions';

export type EvaluateSummary = {
  evaluatedAt: string;
  entitlementsToGrace: number;
  entitlementsToExpired: number;
  bonusToExpired: number;
  contractsToExpired: number;
  itemsToExpired: number;
};

// Avaliador determinístico de vigências (REQUIREMENTS.md §2: cron 5min).
// Regras idempotentes (updateMany com filtro de status, seguro em re-execução):
// - Entitlement ACTIVE com expires_at < now <= grace_until → GRACE.
// - Entitlement (ACTIVE|GRACE) com now > grace_until (ou sem graça e expirado) → EXPIRED.
// - BonusGrant/Contract/ContractItem ACTIVE com fim < now → EXPIRED.
// Vitalícios (expires/ends_at null) nunca são tocados.
//
// Agendamento: cron de 5min da fila em
// apps/workers/src/queues/licensing.evaluate (jobId determinístico por janela).
// Este método é o handler do job e também é acionável manualmente via
// POST /v1/access/admin/evaluate.
@Injectable()
export class AccessEvaluatorService {
  private readonly log = new Logger(AccessEvaluatorService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Versão pura do sweep (sem I/O): matriz de transição p/ teste e dry-run. */
  preview(rows: DatedCandidate[], now = new Date()): { transitions: RowTransition[]; summary: ReturnType<typeof summarizeTransitions> } {
    const transitions = rows.map((r) => evaluateRow(r, now));
    return { transitions, summary: summarizeTransitions(transitions) };
  }

  /**
   * Resume explícito: SUSPENDED → ACTIVE p/ uma origem (evento LicenseRenewed
   * ou ação admin). Idempotente; REVOKED/EXPIRED nunca regridem.
   */
  async resumeEntitlements(origin: string, originId: string): Promise<{ resumed: number }> {
    const r = await this.prisma.accessEntitlement.updateMany({
      where: { origin, originId, status: 'SUSPENDED' },
      data: { status: 'ACTIVE' },
    });
    return { resumed: r.count };
  }

  /**
   * Varredura do lado licensing. É um DETECTOR: conta licenças ativas vencidas
   * além da graça, sem fabricar estado. `status` é o lifecycle CRU
   * (`pending_payment | active | suspended | revoked`; grace/expired são
   * derivados na leitura por `effectiveStatus`), então gravar 'expired' aqui
   * quebraria os gates que testam o status cru.
   */
  async evaluateLicenses(
    now = new Date(),
  ): Promise<{ evaluatedAt: string; skipped: boolean; toExpired: number; reason?: string }> {
    const iso = now.toISOString();
    try {
      const toExpired = await this.prisma.licensingLicense.count({
        where: {
          status: 'active',
          expiresAt: { lt: now },
          OR: [{ graceUntil: null }, { graceUntil: { lt: now } }],
        },
      });
      return { evaluatedAt: iso, skipped: false, toExpired };
    } catch {
      return { evaluatedAt: iso, skipped: true, toExpired: 0, reason: 'sweep licensing falhou' };
    }
  }

  async evaluate(now = new Date()): Promise<EvaluateSummary> {
    const iso = now.toISOString();

    const toGrace = await this.prisma.accessEntitlement.updateMany({
      where: {
        status: 'ACTIVE',
        expiresAt: { lt: now },
        graceUntil: { gte: now },
      },
      data: { status: 'GRACE' },
    });

    const toExpired = await this.prisma.accessEntitlement.updateMany({
      where: {
        status: { in: ['ACTIVE', 'GRACE'] },
        expiresAt: { lt: now },
        OR: [{ graceUntil: null }, { graceUntil: { lt: now } }],
      },
      data: { status: 'EXPIRED' },
    });

    const bonusExpired = await this.prisma.accessBonusGrant.updateMany({
      where: { status: 'ACTIVE', endsAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });

    const contractsExpired = await this.prisma.accessContract.updateMany({
      where: { status: 'ACTIVE', endsAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });

    const itemsExpired = await this.prisma.accessContractItem.updateMany({
      where: { status: { in: ['ACTIVE', 'PENDING_PAYMENT'] }, endsAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });

    const summary: EvaluateSummary = {
      evaluatedAt: iso,
      entitlementsToGrace: toGrace.count,
      entitlementsToExpired: toExpired.count,
      bonusToExpired: bonusExpired.count,
      contractsToExpired: contractsExpired.count,
      itemsToExpired: itemsExpired.count,
    };
    this.log.log(`evaluate ${iso} ${JSON.stringify(summary)}`);
    return summary;
  }
}
