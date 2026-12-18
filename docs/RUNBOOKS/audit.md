# Runbook — Auditoria append-only (SQLite)

Fonte normativa: `PROJECT.md` §§2/4, `docs/LGPD.md` (§1, linha Audit — 5 anos),
`prisma/audit/schema.prisma`, migration `20261218090000_audit_append_only`,
helper `apps/api/src/modules/audit/security-events.ts`.

Tabelas no banco SQLite único:

| Tabela | Conteúdo |
|---|---|
| `audit_audit_events` | trilha de negócio (`license.reveal`, `finance.*`, `dlq.*`…) |
| `audit_security_events` | trilha de segurança (6 tipos: `LOGIN_FAILED`, `MFA_FAILED`, `TOKEN_ROTATED`, `DEVICE_BLOCKED`, `CLONE_SUSPECT`, `KEY_REVEALED`) |

Regra de ouro: **append-only — a aplicação NUNCA faz UPDATE/DELETE.**
Triggers `BEFORE UPDATE/DELETE` abortam qualquer mutação nas duas tabelas
(migration `20261218090000_audit_append_only`; coberto pelo e2e
`apps/api/test/security-event.e2e-spec.ts`). Escrita (INSERT) segue livre.

## 1. Leitura

A trilha é append-only: nunca UPDATE/DELETE. Consultas usam as tabelas
principais (Prisma na API, ou `sqlite3` na VPS).

```sql
-- Janela por data:
SELECT id, actorId, action, entity, entityId, createdAt
  FROM audit_audit_events
 WHERE createdAt >= '2026-10-01' AND createdAt < '2026-11-01'
 ORDER BY createdAt, id LIMIT 100;

-- Segurança por tipo + janela:
SELECT type, actorId, entity, entityId, createdAt
  FROM audit_security_events
 WHERE type = 'LOGIN_FAILED'
   AND createdAt >= datetime('now', '-7 days')
 ORDER BY createdAt DESC LIMIT 100;

-- Correlação ponta-a-ponta (metadata é JSON):
SELECT action, entity, createdAt
  FROM audit_audit_events
 WHERE json_extract(metadata, '$.correlationId') = '<correlationId>';
```

Conexão: `sqlite3 prisma/sqlite/aurumbit.db` (ou `DATABASE_URL_SQLITE`).
A leitura pela API passa pelo `AuditReadService` (Prisma).

## 2. Retenção 5 anos (procedimento administrativo)

`audit_*` **NUNCA entram nos jobs de retenção/purge** (`retention.service.ts`
não os referencia). A evidência é preservada por export WORM; qualquer purge
após o prazo legal é uma janela administrativa explícita:

1. Export WORM da trilha (evidência fiscal/legal) antes de qualquer remoção:
   ```bash
   sqlite3 prisma/sqlite/aurumbit.db ".backup '/worm/audit/aurumbit-$(date -u +%F).db'"
   sha256sum /worm/audit/aurumbit-*.db > /worm/audit/aurumbit-$(date -u +%F).sha256
   ```
2. Só com a política vigente permitindo, remova na janela controlada:
   desative os triggers (`DROP TRIGGER ...`), apague o intervalo, recrie os
   triggers (mesmo DDL da migration) e rode o e2e append-only.
3. Registre ator, motivo e hash do export no próprio `audit_audit_events`
   (INSERT) antes da janela.

Proibido fora do procedimento: `DELETE FROM audit_*`, `UPDATE` em trilha
(quebra a garantia append-only e invalida a cadeia de custódia).

## 3. Incidentes comuns

| Sintoma | Causa provável | Ação |
|---|---|---|
| `append-only (UPDATE/DELETE bloqueado)` | trigger ativo | **esperado** — a garantia funcionando; nunca desative fora do §2 |
| Escrita de security event sumiu | sink indisponível/erro engolido (best-effort) | checar `DATABASE_URL_SQLITE` e logs da API |
| `metadata` sem campo esperado | allowlist de metadata descarta PII por desenho | usar só as chaves permitidas (`reason`, `keyMasked`, `device_hash`, `familyId`, `correlationId`) |
| `SQLITE_BUSY` | escritor concorrente segurando transação | investigar transação longa (regra: nunca segurar txn durante I/O externo) |
