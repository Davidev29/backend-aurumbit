import { Module } from '@nestjs/common';
import { BillingWebhookController } from './webhook.controller';
import { WEBHOOK_QUEUE, createWebhookQueue } from './webhook.queue';
import { BillingWebhookService } from './webhook.service';

// Módulo do webhook Asaas (Fase 4). Standalone de propósito: o billing
// core (`BillingModule`, outro workstream) não é tocado.
// TODO(orquestrador): importar `BillingWebhookModule` no `AppModule`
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
