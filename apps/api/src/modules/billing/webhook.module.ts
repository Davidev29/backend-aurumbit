import { Module } from '@nestjs/common';
import { BillingWebhookController } from './webhook.controller';
import { WEBHOOK_QUEUE, createWebhookQueue } from './webhook.queue';
import { BillingWebhookService } from './webhook.service';

// core (`BillingModule`, outro workstream) não é tocado.
// (1 linha) e habilitar `rawBody: true` no `NestFactory.create`
// (ver `webhook.controller.ts`). Persistência via Prisma/SQLite
// (PrismaModule global) — sem pool PG próprio.
@Module({
  controllers: [BillingWebhookController],
  providers: [
    { provide: WEBHOOK_QUEUE, useFactory: createWebhookQueue },
    BillingWebhookService,
  ],
  exports: [BillingWebhookService, WEBHOOK_QUEUE],
})
export class BillingWebhookModule {}
