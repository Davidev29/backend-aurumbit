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

/**
 * Divide o SQL de uma migration em statements. Diferente de um split por `;`:
 * um `CREATE TRIGGER ... BEGIN ... END;` tem `;` internos e precisa ir inteiro.
 */
export function splitSqlStatements(sql: string): string[] {
  const lines = sql.split(/\r?\n/).filter((l) => !l.trim().startsWith('--'));
  const out: string[] = [];
  let cur: string[] = [];
  let inTrigger = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    cur.push(line);
    if (/^\s*CREATE\s+TRIGGER\b/i.test(line)) inTrigger = true;
    if (inTrigger && /^\s*END\s*;?\s*$/i.test(line)) {
      out.push(cur.join('\n'));
      cur = [];
      inTrigger = false;
      continue;
    }
    if (!inTrigger && /;\s*$/.test(line)) {
      out.push(cur.join('\n'));
      cur = [];
    }
  }
  if (cur.length > 0) out.push(cur.join('\n'));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Aplica prisma/sqlite/migrations/* em ordem. */
export async function applySqliteMigrations(prisma: PrismaService): Promise<void> {
  const migrationsDir = path.join(findRepoRoot(), 'prisma', 'sqlite', 'migrations');
  const dirs = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
    for (const stmt of splitSqlStatements(sql)) {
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
