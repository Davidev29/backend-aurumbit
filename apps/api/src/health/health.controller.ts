import { Controller, Get, HttpCode, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { Public } from '../common/decorators/public.decorator';
import { dlqStore } from '../modules/admin/dlq-store';
import { dlqReadyStatus, type DlqReadyStatus } from './health-dlq';

type ReadyBody = {
  status: 'ok' | 'error';
  database: 'up' | 'down';
  /** Profundidade DLQ (warn quando >0; nunca causa 503 sozinha — ver health-dlq.ts). */
  dlq: DlqReadyStatus;
};

/** Corrida com timeout: lentidão vira `false` (down), nunca trava o endpoint. */
async function withTimeout(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([p.then(() => true as const).catch(() => false as const), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  // Liveness: sem dependências, sempre 200 se o processo está vivo.
  // @Public: probes (K8s/CI) não autenticam — cadeia APP_GUARD pula.
  @Public()
  @Get('live')
  @HttpCode(200)
  live(): { status: string } {
    return { status: 'ok' };
  }

  // Readiness: 200 só com o banco respondendo; senão 503 com envelope de
  // diagnóstico. O probe é o mesmo PrismaService/SQLite usado pela API.
  // A profundidade da DLQ entra como `warn` (nunca 503 sozinha — o replay
  // manual precisa do processo no LB).
  @Public()
  @Get('ready')
  @HttpCode(200)
  async ready(): Promise<ReadyBody> {
    const database = await withTimeout(this.prisma.$queryRawUnsafe('SELECT 1'), 2_000);
    const dlq = dlqReadyStatus(dlqStore.depth());
    const body: ReadyBody = {
      status: database ? 'ok' : 'error',
      database: database ? 'up' : 'down',
      dlq,
    };
    if (body.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }
}
