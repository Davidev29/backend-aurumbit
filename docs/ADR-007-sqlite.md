# ADR-007 — Banco único SQLite via Prisma + fila durável `node:sqlite`

## Status

Aceito. Direção atual do runtime de dados (ver `prisma/sqlite/README.md`).

## Contexto

O sistema é um monólito modular cujos domínios compartilham um único processo
NestJS. A operação de dados precisava ser simples de rodar (dev Windows sem
containers), simples de salvar (um único arquivo) e simples de testar (specs de
integração contra banco real, sem mock de SQL).

## Decisão

1. **Um arquivo SQLite** (`prisma/sqlite/aurumbit.db`) é o banco da aplicação,
   com os 9 domínios lógicos no mesmo schema Prisma, prefixados por domínio.
2. **Prisma é o acesso único** da API: `PrismaService` (`apps/api/src/common/prisma`)
   é global no NestJS. O schema único é **gerado** de `prisma/<domínio>/schema.prisma`
   por `tools/sqlite-schema.mjs`; ninguém edita `prisma/sqlite/schema.prisma` à mão.
3. **A fila durável é `node:sqlite`** (`@aurum-bit/queue`, tabelas `queue_*` no
   mesmo arquivo): retry com backoff, DLQ, singleton por `jobId` e cron próprio.
   Não há serviço externo de fila.
4. **Testes de integração usam banco real**: `createTestDb()`
   (`apps/api/src/common/testing/sqlite-test-db.ts`) aplica a migration num
   arquivo temporário.
5. **Sem serviço externo no runtime**: nenhum container de banco/fila é
   necessário para subir a aplicação.

## Consequências

- (+) Um artefato para backup/restore, dev sem infraestrutura, testes fiéis.
- (+) Menos superfície operacional: sem pooler, sem broker, sem schema/role por
  domínio.
- (−) SQLite serializa escritores: transações precisam ser curtas e nunca
  segurar uma transação durante I/O externo (HTTP, e-mail).
- (−) Recursos ausentes no SQLite (`FOR UPDATE SKIP LOCKED`, `ctid`, `interval`,
  `now()`, `::jsonb`, `= ANY(array)`, `ILIKE`, `LATERAL`) exigem reescrita real
  das queries ao portar um módulo.
- (−) A trilha de auditoria precisa de proteção própria (triggers
  `BEFORE UPDATE/DELETE` ou conexão read-only), já que não existem roles.

## Migração

O schema único e a fila já valem para a base do sistema. O port módulo a módulo
(quem já usa `PrismaService` e quem é o próximo) é a tabela viva de
`prisma/sqlite/README.md`; o contrato de dados não muda durante o port.
