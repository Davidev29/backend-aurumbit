import { Module } from '@nestjs/common';
import { AdminQueuesController } from './admin-queues.controller';
import { AdminCustomersController } from './admin-customers.controller';
import { CustomerPipelineService } from '../modules/customers/customer-pipeline.service';
import { STAFF_DIRECTORY, StaffGuard } from '../common/guards/staff.guard';
import { PrismaService } from '../common/prisma/prisma.service';
import type { StaffDirectory } from '../common/guards/staff.guard';

// Fase 6 (aditivo): agrupa endpoints administrativos (`/admin/*`, admin-only).
// O funil de clientes (`/admin/customers`) usa o PrismaService global e o
// diretório de staff (resolução de e-mail p/ a allowlist).

/**
 * Diretório de staff via `AuthUserIdentity`: o JWT não carrega PII
 * (LGPD §3), então a allowlist `ADMIN_STAFF_EMAILS` é conferida contra o
 * e-mail da identidade no banco. Identidade ausente/erro → `null` →
 * `StaffGuard` nega (fail-closed).
 */
const staffDirectoryProvider = {
  provide: STAFF_DIRECTORY,
  useFactory: (prisma: PrismaService): StaffDirectory => ({
    async emailOf(identityId: string): Promise<string | null> {
      const row = await prisma.authUserIdentity.findUnique({
        where: { id: identityId },
        select: { email_display: true },
      });
      return row?.email_display ?? null;
    },
  }),
  inject: [PrismaService],
};

@Module({
  controllers: [AdminQueuesController, AdminCustomersController],
  imports: [],
  providers: [staffDirectoryProvider, CustomerPipelineService, StaffGuard],
  exports: [CustomerPipelineService],
})
export class AdminModule {}