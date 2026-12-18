# Banco SQLite + Prisma

O banco da aplicação é **um arquivo SQLite único**, acessado pelo Prisma
(`PrismaService`). O mesmo arquivo guarda a **fila durável** (`queue_*`,
`@aurum-bit/queue` sobre `node:sqlite`): não há serviço externo de banco nem de
fila no caminho de execução.

## Estrutura

| Artefato | Caminho | Dono |
|---|---|---|
| Schema único SQLite | `prisma/sqlite/schema.prisma` | **gerado** por `tools/sqlite-schema.mjs` |
| Migration baseline | `prisma/sqlite/migrations/` | `prisma migrate` |
| Banco de dev | `prisma/sqlite/aurumbit.db` (gitignored via `*.db`) | runtime |
| Cliente Prisma | `node_modules/.prisma/client` | `prisma generate` |
| Serviço Nest | `apps/api/src/common/prisma/prisma.service.ts` | API |
| Helper de teste | `apps/api/src/common/testing/sqlite-test-db.ts` | specs de integração |
| Fila durável | `libs/queue/src/sqlite-queue.ts` (tabelas `queue_*`) | API + workers |

Comandos (raiz):

```bash
pnpm sqlite:schema     # regenera o schema a partir dos 9 schemas de domínio + format
pnpm sqlite:generate   # gera o Prisma Client
pnpm sqlite:migrate    # cria/aplica migration no banco de dev
```

`DATABASE_URL_SQLITE="file:./aurumbit.db"` fica no `.env`/`.env.example` (o
caminho é relativo a `prisma/sqlite/`).

## Regras do schema único (o que o gerador faz)

- SQLite não tem schemas: os 9 domínios viram um arquivo só.
- Nomes de model e de tabela ganham o prefixo do domínio (`AuthUserIdentity`,
  tabela `auth_user_identities`) porque `outbox_events` existe em 6 domínios e
  `webhook_receipts` em 2.
- `@@schema` sai; `@@index(map:)` e `@relation("nome")` ganham prefixo (nomes
  são globais no SQLite).
- Enums e `Json` **são mantidos** (aceitos pelo conector SQLite do Prisma 6.8).
- Listas escalares viram `Json` (hoje só `products.platforms`).

## Módulos no Prisma/SQLite

| Módulo | Arquivo | Status |
|---|---|---|
| Funil de clientes (admin) | `apps/api/src/modules/customers/customer-pipeline.service.ts` | ✅ |
| Leitura de auditoria | `apps/api/src/modules/audit/audit-read.service.ts` | ✅ |
| Galeria de imagens de produto | `apps/api/src/modules/products/product-images.service.ts` | ✅ |
| Fila durável | `libs/queue/src/sqlite-queue.ts` | ✅ |
| Persistência de e-mail | `apps/api/src/modules/communications/email.service.ts` | ✅ |
| Relay de e-mail de auth | `apps/api/src/modules/communications/auth-email-relay.service.ts` | ✅ |
| Health/readiness | `apps/api/src/health/health.controller.ts` | ✅ |
| Retention | `apps/api/src/modules/retention` | próximo |
| Support | `apps/api/src/modules/support` | próximo |
| Outbox relay | `apps/api/src/common/outbox` | próximo |
| Products/plans (core) | `apps/api/src/modules/products` | próximo |
| Auth (repositório + sessão) | `apps/api/src/modules/auth` | próximo |
| Access (contracts/bonus/sync/evaluator) | `apps/api/src/modules/access` | próximo |
| Licensing (licenses/devices/offline/promotions) | `apps/api/src/modules/licensing` | próximo |
| Finance (service/sync/automação/projeções/notificações) | `apps/api/src/modules/finance` | próximo |
| Billing (service/webhook/reconcile) | `apps/api/src/modules/billing` | próximo |

O padrão de spec de integração: `createTestDb()` aplica a migration num arquivo
temporário e o serviço roda contra Prisma de verdade (sem mock de SQL).

## Próximos passos

- Portar os módulos restantes da tabela acima para `PrismaService`.
- Garantir `pnpm sqlite:generate` no CI antes de test/build (o client não é
  versionado).
- Deploy/CI/scripts e e2e rodando no runtime SQLite.
- Backup/restore do arquivo SQLite (cópia consistente com WAL).
- Auditoria append-only: SQLite não tem roles, então a proteção da trilha
  precisa de triggers `BEFORE UPDATE/DELETE` (ou conexão read-only para leitura)
  antes de considerar a trilha protegida.

## Cuidados ao portar

- `@updatedAt` do Prisma atualiza `updatedAt` em qualquer update.
- SQLite não tem `FOR UPDATE SKIP LOCKED`, `ctid`, `interval`, `now()`,
  `::jsonb`, `= ANY(array)`, `ILIKE`, `LATERAL` — queries que dependem disso
  precisam ser reescritas de verdade, não traduzidas.
