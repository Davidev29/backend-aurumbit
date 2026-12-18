import { Module } from '@nestjs/common';
import { CommunicationsController } from './communications.controller';
import { EmailService } from './email.service';
import { AuthEmailRelayService } from './auth-email-relay.service';

// Fase 4 — Communications (Resend + templates reais, PROJECT.md §§5-6).
// Rotas: `POST /webhooks/resend` (fora do `/v1`, ver main.ts).
// Persistência: Prisma/SQLite (`CommunicationsEmailMessage`,
// `CommunicationsWebhookReceipt`, `AuthOutboxEvent`).
// Envio/filas: handler puro `email-sender.worker.ts` + opções
// `comm.queues.ts` (consumo no boot dos workers, outro workstream);
// mapeamento domínio→e-mail em `email-consumer.ts` (stub se produtor ausente).
@Module({
  controllers: [CommunicationsController],
  providers: [EmailService, AuthEmailRelayService],
  exports: [EmailService, AuthEmailRelayService],
})
export class CommunicationsModule {}
