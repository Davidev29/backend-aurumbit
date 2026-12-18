import { Module } from '@nestjs/common';
import { AccessAdminController } from './access-admin.controller';
import { AccessCheckService } from './access-check.service';
import { AccessEvaluatorService } from './access-evaluator.service';
import { AccessController } from './access.controller';
import { BonusService } from './bonus.service';
import { CheckAccessCacheService } from './check-access-cache.service';
import { ContractsService } from './contracts.service';

// Fase 2 — Access base (contratos, entitlements, bônus, avaliador).
// Persistência: PrismaService/SQLite (schema único); sem pool próprio.
// RBAC real: RolesGuard (APP_GUARD global) + @Roles('STAFF_ADMIN') nas rotas de admin.
@Module({
  controllers: [AccessController, AccessAdminController],
  providers: [
    CheckAccessCacheService,
    AccessCheckService,
    ContractsService,
    BonusService,
    AccessEvaluatorService,
  ],
})
export class AccessModule {}
