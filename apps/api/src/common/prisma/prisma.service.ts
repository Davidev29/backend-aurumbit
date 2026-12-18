import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Cliente Prisma único do processo (SQLite).
 *
 * O schema vive em `prisma/sqlite/schema.prisma` (gerado por
 * `tools/sqlite-schema.mjs` a partir dos 9 domínios) e o arquivo do banco é
 * apontado por `DATABASE_URL_SQLITE` (`file:./aurumbit.db`, relativo ao schema).
 *
 * SQLite aceita um único escritor por vez: para manter as transações curtas,
 * não segure uma transação enquanto chama serviços externos (HTTP, e-mail).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
