import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingFlowController } from './billing-flow.controller';
import { BillingFlowService } from './billing-flow.service';
import { BillingOutboxRelayService } from './billing-outbox-relay.service';
import { BillingReconciliationCron } from './reconcile.cron';
import { BillingReconciliationService } from './reconcile.service';
import { BillingService } from './billing.service';

// libs/asaas-adapter; webhook controller em outro workstream).
// Persistência via Prisma/SQLite (PrismaModule global); sem acesso a outros
// domínios.
// webhook mock + relay outbox (jobId=eventId). Núcleo acima preservado.
@Module({
  controllers: [BillingController, BillingFlowController],
  providers: [
    BillingService,
    BillingFlowService,
    BillingOutboxRelayService,
    BillingReconciliationService,
    BillingReconciliationCron,
  ],
  exports: [BillingService, BillingFlowService, BillingReconciliationService],
})
export class BillingModule {}
