import { Injectable, Logger } from '@nestjs/common';
import {
  OUTBOX_RELAY_BATCH,
  OUTBOX_RELAY_DOMAINS,
  type RelayQueue,
  prismaOutboxStore,
  relayOutboxBatch,
} from '../../common/outbox/outbox-relay';
import { PrismaService } from '../../common/prisma/prisma.service';

// Relay billing (Fase 4). Drena `BillingOutboxEvent` → fila com
// `jobId = eventId`; marca `published` após enfileirar. Outros domínios usam o
// mesmo helper `relayOutboxBatch` com o próprio model (ver OUTBOX_RELAY_MODELS).
// A fila real é injetada no boot; sem fila disponível o tick é no-op registrado.

@Injectable()
export class BillingOutboxRelayService {
  private readonly log = new Logger(BillingOutboxRelayService.name);
  private readonly store;

  constructor(prisma: PrismaService) {
    this.store = prismaOutboxStore(prisma, 'billingOutboxEvent');
  }

  domains(): readonly string[] {
    return OUTBOX_RELAY_DOMAINS;
  }

  async relay(
    queue: RelayQueue,
    limit = OUTBOX_RELAY_BATCH,
  ): Promise<{ claimed: number; published: number; eventIds: string[] }> {
    const out = await relayOutboxBatch(this.store, queue, { limit });
    this.log.log(`outbox relay billing: ${out.published}/${out.claimed} publicados`);
    return out;
  }
}
