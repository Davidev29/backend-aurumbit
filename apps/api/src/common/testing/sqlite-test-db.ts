import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Banco SQLite real para testes de integração: arquivo temporário + migration
 * baseline aplicada. Usar em specs que exercitam Prisma de verdade (nada de
 * mock de SQL). O cleanup remove o arquivo e os journals do SQLite.
 */
export interface TestDb {
  prisma: PrismaService;
  cleanup: () => Promise<void>;
}

/** Sobe a árvore até achar a raiz do monorepo. */
export function findRepoRoot(start: string = process.cwd()): string {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error('raiz do monorepo não encontrada (pnpm-workspace.yaml)');
}

/** Aplica prisma/sqlite/migrations/* em ordem (DDL simples separado por `;`). */
export async function applySqliteMigrations(prisma: PrismaService): Promise<void> {
  const migrationsDir = path.join(findRepoRoot(), 'prisma', 'sqlite', 'migrations');
  const dirs = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
    const cleaned = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    for (const stmt of cleaned.split(';').map((s) => s.trim()).filter(Boolean)) {
      await prisma.$executeRawUnsafe(stmt);
    }
  }
}

export async function createTestDb(): Promise<TestDb> {
  const dbFile = path
    .join(os.tmpdir(), `aurum-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`)
    .replace(/\\/g, '/');
  const prisma = new PrismaService({ datasourceUrl: `file:${dbFile}` });
  await prisma.$connect();
  await applySqliteMigrations(prisma);

  return {
    prisma,
    cleanup: async () => {
      await prisma.$disconnect();
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        try {
          fs.unlinkSync(dbFile + suffix);
        } catch {
          // arquivo pode não existir
        }
      }
    },
  };
}
