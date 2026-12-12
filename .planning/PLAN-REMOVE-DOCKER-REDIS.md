# PLANO COMPLETO — remover Docker e Redis (e reprocessar tudo do zero)

> Status: proposta (nada executado). Autor: agente, a pedido do David.
> Escopo: tirar **Docker** e **Redis** das dependências de execução em dev e em
> produção, mantendo **PostgreSQL** (invariantes de segurança dependem dele) e
> preservando o comportamento observável do sistema.
> "Reprocessar tudo desde o início" aqui = recriar o ambiente e o banco do
> zero (drop → init → migrate → seed → subir apps → smoke), não re-treinar IA.

## Progresso de execução

Atualizado em 2026-12-12. Branch: `chore/remove-docker-redis` (tag
`pre-no-docker-redis` no `main`).

- [x] Fase 0.1 branch + tag de rollback
- [x] Fase 0.3 baseline: `pnpm lint` e `pnpm typecheck` verdes; `turbo run test` verde
      (666 testes da API + workers/admin/portal/contracts)
- [x] Fase 0.5 inventário de dependências (código, compose, CI, obs)
- [ ] Fase 0.2 backup do banco (bloqueado: sem Postgres rodando nesta máquina)
- [ ] Fase 0.6 reconstrução do zero (bloqueada pelo mesmo motivo)
- [x] Fase 1.1 `pg-boss` adicionado; `bullmq`/`ioredis` removidos de api e workers
- [x] Fase 1.2 lib compartilhada `libs/queue` (`@aurum-bit/queue`) com 9 testes
- [x] Fase 1.3 produtores da API migrados (webhook, finance sync/projeção/automação, retenção)
- [x] Fase 1.4 workers migrados para consumidores pg-boss (retry/DLQ/cron no banco)
- [x] Fase 1.5 `REDIS_URL` removido do env schema, health (`/health/ready` = Postgres + DLQ),
      caches de acesso (memória por processo) e do compose
- [x] Fase 1.6 `init-consolidated.sql`: role `app_queue` + schema `queue` (mínimo privilégio)
- [x] Fase 1.7 métrica `bullmq_dlq_depth` renomeada para `queue_dlq_depth`
      (código, lib de observabilidade, dashboards, alertas, carga e SLOs)
- [ ] Fase 1.8 teste de integração real da fila com Postgres (depende de banco)
- [ ] Fases 2–5 (Docker out em dev/prod, reprocessar, limpeza final)

---

## 0. Por que Postgres fica (e Redis sai)

| Dependência | Veredito | Motivo |
|---|---|---|
| Docker | **Sai** | É só empacotamento/orquestração. Nada no código conhece Docker. |
| Redis | **Sai, com reescrita da fila** | Único uso real: BullMQ (fila) + caches best-effort. Fila vira Postgres. |
| PostgreSQL | **Fica** | 9 schemas, 9 roles, GRANT/REVOKE append-only, `FOR UPDATE SKIP LOCKED`, `jsonb`, enums. Trocar por SQLite eliminaria garantias de auditoria e isolamento. |

Evidências levantadas no repo:

- `deploy/init-consolidated.sql` — schemas/roles/grants por domínio; audit
  append-only (`app_audit_append` = `SELECT, INSERT`).
- `apps/api/src/common/outbox/outbox-relay.ts`,
  `apps/api/src/modules/licensing/devices.service.ts`,
  `apps/api/src/modules/communications/auth-email-relay.service.ts` —
  `FOR UPDATE SKIP LOCKED`, `::jsonb`.
- `apps/api/src/config/env.schema.ts:60` — `REDIS_URL` obrigatório.
- `apps/api/src/health/health.controller.ts:69-90` — `/health/ready` = 503 sem
  Redis.
- `apps/workers/src/main.ts:41-76` e seguintes — workers não sobem sem Redis
  (ping + BullMQ Queue/Worker).
- `apps/api/src/common/queue/queue-driver.ts` — `QUEUE_DRIVER=memory` é o
  default; em produção loga ERROR.
- Rate limit é **em memória** (`common/rate-limit/global-rate-limit.guard.ts`),
  não usa Redis.
- `apps/api/src/modules/access/{sync,check-access-cache}.service.ts` usam
  Redis só como cache best-effort com fallback em memória.

---

## 1. Invariantes (não podem quebrar em nenhuma fase)

1. Auditoria append-only continua garantida por role de banco.
2. Nenhuma senha/segredo em arquivo versionado, log ou argv.
3. `POST /v1/billing/webhooks/asaas` responde sem depender da fila (ack nunca
   pendura).
4. Idempotência por `eventId` preservada em sync, billing, licensing, finance.
5. DLQ com `jobId` original preservado para replay manual.
6. Retry exponencial (5 tentativas) preservado.
7. `/health/live` sempre 200; `/health/ready` reflete Postgres (e só ele).
8. Nenhum job é perdido silenciosamente em restart.

---

## 2. Decisões de arquitetura

**D1 — Fila em Postgres: `pg-boss` (recomendado) vs tabela própria.**
- `pg-boss` (recomendado): 1 dependência npm substitui `bullmq` + `ioredis`,
  usa Postgres, tem retry/backoff, DLQ, cron/repeat, `SKIP LOCKED` interno,
  singleton por jobId. Roda no mesmo banco `aurumbit`.
- Alternativa: tabela `queue_jobs` própria com `FOR UPDATE SKIP LOCKED`,
  seguindo o padrão já usado nos outbox. Mais código para manter (claim,
  retry, DLQ, agendamento), zero dependência nova.
- Decisão pendente de confirmação do David. O plano abaixo vale para as duas;
  onde divergir está marcado.

**D2 — Postgres permanece** (nativo em dev e prod). Nada de SQLite.

**D3 — Dev no Windows sem Docker:** Postgres nativo (instalador EDB ou
binários zip), `psql` no PATH, sem PgBouncer (conexão direta 5432), sem
Mailhog (e-mail em log ou Mailpit nativo opcional).

**D4 — Produção na VPS sem Docker:** processos Node via `systemd`
(endurecido), Postgres nativo, Caddy nativo para TLS, deploy por
`git pull + build + migrate + restart`, backup por `pg_dump` + cópia externa.

**D5 — Schema/role da fila:** criar `queue` schema + role `app_queue`
(mínimo privilégio) em `init-consolidated.sql`, ou deixar o pg-boss usar um
schema próprio com uma URL dedicada `DATABASE_URL_QUEUE`. Não misturar com
schemas de domínio.

---

## 3. FASE 0 — Congelar e provar o baseline (antes de mudar qualquer coisa)

| # | Tarefa | Saída/aceite |
|---|---|---|
| 0.1 | Criar branch `chore/remove-docker-redis` e tag de rollback | `git tag pre-no-docker-redis` |
| 0.2 | Backup completo: `pg_dump` do `aurumbit` (9 schemas) + `.env` cifrado | dump restaurável em ambiente limpo |
| 0.3 | Baseline de qualidade: `pnpm -w lint`, `typecheck`, `test` | resultados registrados no PR |
| 0.4 | Baseline e2e (o que roda hoje) | lista do que passa/fica pendente |
| 0.5 | Inventário final: `grep -ri "docker\|redis\|bullmq\|ioredis"` em código, scripts, CI e docs | lista anexada ao plano |
| 0.6 | Provar o "reprocessar do zero" ANTES das mudanças: drop do banco local + init + migrate + seed + apps | ambiente sobe do zero hoje |

Aceite da fase: é possível reconstruir tudo do zero com o processo atual e há
backup + baseline documentados.

---

## 4. FASE 1 — Redis fora (mudança de código)

### 4.1 Fila no Postgres

| # | Tarefa | Arquivos principais |
|---|---|---|
| 1.1 | Adicionar `pg-boss` (ou criar `queue_jobs`) e remover `bullmq`/`ioredis` dos `package.json` de `apps/api` e `apps/workers` | `apps/api/package.json`, `apps/workers/package.json`, `pnpm-lock.yaml` |
| 1.2 | Criar schema/role da fila em `init-consolidated.sql` (ver D5) e grants mínimos | `deploy/init-consolidated.sql` |
| 1.3 | Substituir `common/queue/queue-driver.ts`: eliminar o driver `memory`/`bullmq`, driver único Postgres; manter o log de anúncio | `apps/api/src/common/queue/queue-driver.ts` (+ spec) |
| 1.4 | Rewire dos produtores da API: billing webhook, finance sync/projeções/automação, retention | `apps/api/src/modules/billing/webhook.queue.ts`, `modules/finance/*.queue.ts`, `modules/retention/*` |
| 1.5 | Rewire dos workers: Queue/Worker → consumidores pg-boss; preservar retry 5x exp, DLQ com jobId, repeat/cron (evaluate 5min, recon hourly/daily) | `apps/workers/src/main.ts`, `apps/workers/src/queues/*` |
| 1.6 | Manter `POST` interno idempotente entre worker e API (não mover efeito de negócio) | sem mudança de contrato |

### 4.2 Remover Redis do runtime

| # | Tarefa | Arquivos |
|---|---|---|
| 1.7 | Remover `REDIS_URL` do schema/env e de `.env.example` | `apps/api/src/config/env.schema.ts`, `.env.example` |
| 1.8 | `/health/ready`: remover probe Redis; status = Postgres (+ DLQ). Atualizar o envelope e o e2e | `apps/api/src/health/health.controller.ts`, `apps/api/test/health.e2e-spec.ts` |
| 1.9 | Caches: `check-access` e `access/sync` passam a só memória (ou cache em tabela, se necessário) | `modules/access/*.service.ts` |
| 1.10 | Workers: remover ping/Redis do boot; env só com `API_BASE_URL`, chaves internas e DB | `apps/workers/src/main.ts` |
| 1.11 | Remover `redis` do compose e de qualquer script/CI | `deploy/*`, `.github/*` |
| 1.12 | Atualizar specs: `queue-driver.spec.ts`, `auth-concurrency.spec.ts`, `setup-e2e.ts` | testes |

### Aceite da Fase 1

- `grep -ri "bullmq\|ioredis\|REDIS_URL" apps deploy .github` → vazio (fora de docs históricos).
- `pnpm -w test` verde; `health.e2e-spec` esperando só postgres/dlq.
- Subir API + workers **sem Redis instalado** e processar um job de ponta a ponta (ex.: `finance.sync` ou `communications.send` stub) com retry e DLQ comprovados por teste de integração.
- Reiniciar os workers no meio de um job: nada perdido (fila em Postgres).

---

## 5. FASE 2 — Docker fora do DEV (Windows)

| # | Tarefa | Detalhe |
|---|---|---|
| 2.1 | Instalar Postgres nativo 16 no Windows | instalador EDB; porta 5432; `psql` no PATH |
| 2.2 | Criar banco/roles/schemas sem container | adaptar `deploy/init-dbs.sh` + rodar `init-consolidated.sql` com `psql` |
| 2.3 | Ajustar `.env` de dev | hosts `localhost:5432`, remover `pgbouncer=true`/6432, sem `REDIS_URL` |
| 2.4 | Reescrever `start-backend.ps1` sem compose | sobe `pnpm` para api/workers/admin/portal, checa HTTP, logs em arquivo, Ctrl+C para tudo |
| 2.5 | E-mail de dev | transport de log por padrão; Mailpit nativo opcional (SMTP 1025) |
| 2.6 | Arquivar/remover Dockerfiles e compose | decidir junto com a Fase 3 (só remover de vez quando prod migrar) |
| 2.7 | Atualizar `README`/runbook de dev | passo a passo Windows sem Docker |

### Aceite da Fase 2

- Máquina Windows sem Docker: `start-backend.ps1` sobe API/workers/admin/portal + Postgres nativo; login admin funciona; testes rodam.
- Nenhum comando de dev depende de `docker`.

---

## 6. FASE 3 — Docker fora da PRODUÇÃO (VPS Ubuntu)

| # | Tarefa | Detalhe |
|---|---|---|
| 3.1 | Instalar Postgres nativo + Caddy nativo | `apt install postgresql caddy`; firewall só 22/80/443 |
| 3.2 | Criar usuário de sistema `aurum` e diretórios | `/opt/aurum`, `/etc/aurum`, `/var/lib/aurum` |
| 3.3 | `systemd` units endurecidos: `aurum-api`, `aurum-workers`, `aurum-admin`, `aurum-portal` | `User=aurum`, `EnvironmentFile` 600, `NoNewPrivileges`, `ProtectSystem=strict`, `PrivateTmp`, `Restart=always` |
| 3.4 | Caddy: TLS automático + reverse proxy | `aurumbit.com` → admin/portal; `api.aurumbit.com` → 3000 |
| 3.5 | `deploy/deploy-native.sh` | `git pull`, `pnpm install --frozen-lockfile`, build, `prisma migrate deploy`, `systemctl restart`, smoke |
| 3.6 | Migrations/verificação sem Docker | `migrate-all.sh` com `psql` direto; `print-verification-token.sh` com `psql`; `disk-check.sh` sem `docker system df` |
| 3.7 | Backup e restore | `pg_dump` diário + envio externo cifrado; drill de restore documentado |
| 3.8 | CI/CD | CI com serviço Postgres do GitHub Actions (sem compose); CD via SSH + `deploy-native.sh`; aposentar `docker/build-push` |
| 3.9 | Remover `docker-compose*.yml`, `Dockerfile*`, `.dockerignore` e docs de compose | fazer por último, com rollback garantido |

### Aceite da Fase 3

- VPS sem Docker: API/workers/admin/portal/saudáveis via `systemctl status`, TLS ok, login admin ok, webhook responde, workers processam.
- Deploy de uma mudança trivial pelo `deploy-native.sh`.
- Restore de backup validado.
- CI e CD verdes sem Docker.

---

## 7. FASE 4 — Reprocessar tudo do zero (ambiente limpo)

> Executar depois das fases 1–3, no ambiente sem Docker/Redis.

| # | Passo | Comando (referência) |
|---|---|---|
| 4.1 | Parar apps | `systemctl stop aurum-api aurum-workers aurum-admin aurum-portal` (ou Ctrl+C local) |
| 4.2 | Backup final antes do drop | `pg_dump -Fc aurumbit > pre-reprocess.dump` |
| 4.3 | Dropar e recriar o banco | `DROP DATABASE aurumbit; CREATE DATABASE aurumbit;` |
| 4.4 | Recriar roles/schemas/grants | `bash deploy/init-dbs.sh` + `psql ... -f deploy/init-consolidated.sql` |
| 4.5 | Migrations | `MIGRATE_AS_MIGRATOR=1 bash deploy/scripts/migrate-all.sh` |
| 4.6 | Seed (admin do David + catálogo) | `SEED_ADMIN_EMAIL=david@aurumbit.com.br SEED_ADMIN_PASSWORD='<via env>' bash deploy/scripts/seed-prod.sh` |
| 4.7 | Subir apps | `pnpm` local ou `systemctl start` na VPS |
| 4.8 | Smoke | `/health/live`, `/health/ready`, login admin, criar/validar licença, webhook sintético, e-mail |
| 4.9 | Rebuild do grafo de conhecimento | `cd docs/knowledge-v2 && npm run rebuild` |

### Aceite da Fase 4

Banco vazio → sistema funcional com os 9 schemas, admin logando e um fluxo
completo (licença + pagamento + e-mail) exercitado no ambiente limpo.

---

## 8. FASE 5 — Limpeza e prova de ausência

| # | Tarefa | Aceite |
|---|---|---|
| 5.1 | `grep -ri "docker" --exclude-dir=node_modules --exclude-dir=.git` | só docs históricos com nota de remoção |
| 5.2 | `grep -ri "redis\|bullmq\|ioredis"` | vazio no código/config |
| 5.3 | Atualizar `docs/ARCHITECTURE*.md`, `docs/RUNBOOKS/*`, `.env.example` | docs batem com a realidade |
| 5.4 | Rebuild do knowledge graph | `npm run rebuild` ok |
| 5.5 | Relatório final no PR | checklist das fases com evidências |

---

## 9. Riscos e mitigação

| Risco | Impacto | Mitigação |
|---|---|---|
| Regressão na fila ao trocar BullMQ → Postgres | Alto | Testes de integração de retry/DLQ/idempotência; rodar em paralelo em staging antes de prod |
| Contenção de locks no Postgres com muitos jobs | Médio | `SKIP LOCKED`, lotes pequenos, índice na fila, medir latência |
| `pg-boss` muda schema entre versões | Médio | Versão travada no lockfile + migration própria documentada |
| Deploy systemd menos isolado que container | Médio | hardening de unit (`ProtectSystem`, usuário próprio, `NoNewPrivileges`) |
| CI/CD reescrito | Alto (esforço) | Fazer depois de dev/prod estáveis; manter compose até o último passo |
| Postgres nativo no Windows (encoding/firewall) | Baixo | `psql -c "show server_encoding"` = UTF8; regra de firewall local |
| Perda de dados no drop da Fase 4 | Alto | Backup em 4.2 + restore drill antes |

---

## 10. Rollback

- Branch + tag `pre-no-docker-redis` e compose/Dockerfiles mantidos até a Fase 3
  terminar (remoção é o último passo).
- Backup `pre-reprocess.dump` permite restaurar o banco.
- Cada fase tem aceite próprio: falhou, para e reverte só a fase.

---

## 11. Esforço estimado (1 dev sênior)

| Fase | T-shirt | Dias de dev (aprox.) |
|---|---|---|
| 0 — Baseline/backup | P | 1–2 |
| 1 — Redis fora (fila em Postgres) | G | 5–8 |
| 2 — Dev sem Docker | M | 2–3 |
| 3 — Prod sem Docker + CI/CD | G | 5–8 |
| 4 — Reprocessar do zero | P | 1 |
| 5 — Limpeza/docs | P | 1 |
| **Total** | | **~15–23 dias** |

O maior custo não é o Redis: é o CI/CD e o deploy de produção fora do compose.
Se o objetivo for só "rodar sem Docker na minha máquina", a Fase 2 isolada
resolve em 2–3 dias. Se for remover Redis, a Fase 1 é obrigatória e é a única
que mexe em código de aplicação.

---

## 12. Ordem recomendada de execução

1. Fase 0 (baseline + backup)
2. Fase 2 (dev sem Docker) — alívio imediato, não mexe em código
3. Fase 1 (Redis fora) — a parte de engenharia de verdade
4. Fase 4 parcial (reprocessar local)
5. Fase 3 (prod sem Docker + CI/CD)
6. Fase 4 na VPS
7. Fase 5 (limpeza final e remoção dos arquivos Docker)
