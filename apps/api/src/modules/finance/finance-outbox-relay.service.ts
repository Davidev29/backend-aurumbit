import { Injectable, Logger } from '@nestjs/common';
import {
  OUTBOX_RELAY_BATCH,
  OUTBOX_RELAY_DOMAINS,
  type RelayQueue,
  prismaOutboxStore,
  relayOutboxBatch,
} from '../../common/outbox/outbox-relay';
import { PrismaService } from '../../common/prisma/prisma.service';

// Relay finance (Fase 5). Drena para a fila com `jobId = eventId`; marca
// `published` após enfileirar. Duas outboxes no domínio finance:
// - `FinanceFinanceOutboxEvent` (sync billing→finance): FinanceTransactionPosted,
//   ReceivableOverdue, ProjectionRecomputed → audit/reporting/notifications.
// - `FinanceFinanceOutbox` (núcleo: baixas): finance.receivable.received.v1,
//   finance.payable.paid.v1 (mesmo contrato: jobId=eventId).
// A fila real é injetada no boot; sem fila disponível o tick é no-op registrado.

@Injectable()
export class FinanceOutboxRelayService {
  private readonly log = new Logger(FinanceOutboxRelayService.name);
  private readonly syncStore;
  private readonly coreStore;

  constructor(prisma: PrismaService) {
    this.syncStore = prismaOutboxStore(prisma, 'financeFinanceOutboxEvent');
    this.coreStore = prismaOutboxStore(prisma, 'financeFinanceOutbox');
  }

  domains(): readonly string[] {
    return OUTBOX_RELAY_DOMAINS;
  }

  async relay(
    queue: RelayQueue,
    limit = OUTBOX_RELAY_BATCH,
  ): Promise<{ claimed: number; published: number; eventIds: string[] }> {
    const out = await relayOutboxBatch(this.syncStore, queue, { limit });
    this.log.log(`outbox relay finance.sync: ${out.published}/${out.claimed} publicados`);
    return out;
  }

  /** Drena a outbox do núcleo (baixas) pelo mesmo contrato. */
  async relayCore(
    queue: RelayQueue,
    limit = OUTBOX_RELAY_BATCH,
  ): Promise<{ claimed: number; published: number; eventIds: string[] }> {
    const out = await relayOutboxBatch(this.coreStore, queue, { limit });
    this.log.log(`outbox relay finance.core: ${out.published}/${out.claimed} publicados`);
    return out;
  }
}
