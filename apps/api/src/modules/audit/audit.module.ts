import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditReadService } from './audit-read.service';
import { AuditService } from './audit.service';

// Leitura SQLite (aditivo): `GET /v1/audit/events` via AuditReadService sobre
// `AuditAuditEvent` (PrismaService global).
// RBAC real: RolesGuard (APP_GUARD global) + @Roles('STAFF_ADMIN') na rota de leitura.
@Module({
  controllers: [AuditController],
  providers: [AuditService, AuditReadService],
  exports: [AuditService, AuditReadService],
})
export class AuditModule {}
