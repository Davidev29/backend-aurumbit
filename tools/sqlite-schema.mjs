#!/usr/bin/env node
/**
 * Gera o schema Prisma único do SQLite a partir dos 9 schemas de domínio.
 *
 * Regras da conversão (SQLite não tem schemas, roles nem listas escalares):
 * - um único datasource SQLite (env DATABASE_URL_SQLITE);
 * - nomes de model/enum de tabela prefixados pelo domínio (evita colisão:
 *   outbox_events aparece em 6 domínios, webhook_receipts em 2);
 * - @@schema removido (não existe no SQLite);
 * - listas escalares viram Json (@default("[]") quando havia @default([]));
 * - enums e Json são mantidos (o conector SQLite do Prisma 6.8 aceita);
 * - nomes de índice/constraint recebem o prefixo do domínio (nomes são globais).
 *
 * Uso: node tools/sqlite-schema.mjs
 * Saída: prisma/sqlite/schema.prisma (não editar à mão)
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SOURCE = path.join(ROOT, 'prisma');
const TARGET_DIR = path.join(SOURCE, 'sqlite');
const TARGET = path.join(TARGET_DIR, 'schema.prisma');

const domains = fs
  .readdirSync(SOURCE, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== 'sqlite')
  .map((d) => d.name)
  .filter((d) => fs.existsSync(path.join(SOURCE, d, 'schema.prisma')))
  .sort();

const pascal = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

const enumNames = new Set();
for (const domain of domains) {
  const text = fs.readFileSync(path.join(SOURCE, domain, 'schema.prisma'), 'utf8');
  for (const m of text.matchAll(/^enum (\w+) \{/gm)) enumNames.add(m[1]);
}

const parts = [];
const collisions = [];
for (const domain of domains) {
  const prefix = pascal(domain);
  let text = fs.readFileSync(path.join(SOURCE, domain, 'schema.prisma'), 'utf8');

  text = text.replace(/^generator \w+ \{[\s\S]*?^\}\s*$/gm, '');
  text = text.replace(/^datasource \w+ \{[\s\S]*?^\}\s*$/gm, '');
  text = text.replace(/^\s*@@schema\([^)]*\)\s*$/gm, '');

  const modelNames = [...text.matchAll(/^model (\w+) \{/gm)].map((m) => m[1]);
  for (const from of modelNames) {
    const to = prefix + from;
    text = text.replace(new RegExp(`^model ${from} \\{`, 'm'), `model ${to} {`);
    // só em posição de tipo: "campo Tipo", "campo Tipo?" ou "campo Tipo[]"
    text = text.replace(new RegExp(`^(\\s+\\w+\\s+)${from}(\\[\\])?(\\??)(\\s|$)`, 'gm'), `$1${to}$2$3$4`);
  }

  text = text.replace(/@relation\("(\w+)"/g, `@relation("${domain}_$1"`);
  text = text.replace(/^\s*@@map\("(\w+)"\)/gm, `  @@map("${domain}_$1")`);
  text = text.replace(/map: "(\w+)"/g, `map: "${domain}_$1"`);

  // listas escalares (única: products.platforms String[] @default([]))
  text = text.replace(
    /^(\s+\w+\s+)(String|Int|Boolean|Float|DateTime|Json|Bytes|Decimal|BigInt)\[\](\s+@default\(\[\]\))?/gm,
    (_m, field, _type, def) => `${field}Json${def ? ' @default("[]")' : ''}`,
  );

  // todo model ganha @@map explícito com prefixo do domínio
  text = text.replace(/(^model (\w+) \{[\s\S]*?)(^\})/gm, (all, body, name, close) => {
    if (/@@map\(/.test(body)) return all;
    return `${body.replace(/\s*$/, '')}\n  @@map("${snake(name)}")\n${close}`;
  });

  // enum com nome repetido entre domínios seria colisão: registrar
  for (const m of text.matchAll(/^enum (\w+) \{/gm)) {
    if (enumNames.has(m[1]) && [...enumNames].filter((e) => e === m[1]).length > 1) collisions.push(m[1]);
  }

  parts.push(`// ===== ${domain.toUpperCase()} =====\n${text.trim()}`);
}

const header = `// GERADO por tools/sqlite-schema.mjs a partir de prisma/<domínio>/schema.prisma.
// NÃO editar à mão: rode \`node tools/sqlite-schema.mjs\` e depois \`prisma format\`.

generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "sqlite"
  url      = env("DATABASE_URL_SQLITE")
}`;

fs.mkdirSync(TARGET_DIR, { recursive: true });
fs.writeFileSync(TARGET, `${header}\n\n${parts.join('\n\n')}\n`);
console.log(`OK: ${TARGET}`);
console.log(`domínios: ${domains.length} · enums: ${enumNames.size}${collisions.length ? ` · colisões: ${collisions}` : ''}`);
