import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/** Cliente Prisma/SQLite único do processo, disponível em qualquer módulo. */
@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
