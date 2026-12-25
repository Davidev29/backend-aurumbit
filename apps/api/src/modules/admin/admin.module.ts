import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { DlqAdminGuard } from './dlq-admin.guard';
import { DlqAdminController } from './dlq.controller';

// de `/admin/queues` — sem tocar em nenhum módulo de domínio).
@Module({
  imports: [AuditModule],
  controllers: [DlqAdminController],
  providers: [DlqAdminGuard],
})
export class DlqAdminModule {}
