import { Module } from '@nestjs/common';
import { CommunicationsController } from './communications.controller';
import { EmailService } from './email.service';
import { AuthEmailRelayService } from './auth-email-relay.service';

// Rotas: `POST /webhooks/resend` (fora do `/v1`, ver main.ts).
// Persistência: Prisma/SQLite (`CommunicationsEmailMessage`,
// `CommunicationsWebhookReceipt`, `AuthOutboxEvent`).
// Envio/filas: handler puro `email-sender.worker.ts` + opções
// `comm.queues.ts` (consumo no boot dos workers, outro workstream);
@Module({
  controllers: [CommunicationsController],
  providers: [EmailService, AuthEmailRelayService],
  exports: [EmailService, AuthEmailRelayService],
})
export class CommunicationsModule {}
