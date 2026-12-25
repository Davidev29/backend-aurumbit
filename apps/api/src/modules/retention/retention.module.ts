import { Module } from '@nestjs/common';
import { RetentionCron } from './retention.cron';
import { RetentionMetrics } from './retention.metrics';

// o `RetentionCron` (dry-run default + métricas `retention.*`).
@Module({
  providers: [RetentionCron, RetentionMetrics],
  exports: [RetentionCron, RetentionMetrics],
})
export class RetentionModule {}
