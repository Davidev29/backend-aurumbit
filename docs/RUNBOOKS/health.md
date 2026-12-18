# Runbook — /health, /ready, /metrics

Alvos: `apps/api` expõe; `libs/observability` mantém os contratos; CI/CD faz smoke.

## 1. Endpoints

| Endpoint | Significado | Resposta OK |
|---|---|---|
| `GET /health/live` | Liveness: processo responde (sem dependências) | `200 {"status":"ok"}` |
| `GET /health/ready` | Readiness: banco SQLite respondendo + profundidade da DLQ | `200 {"status":"ok","database":"up","dlq":{...}}`; senão `503 {"status":"error",...}` |
| `GET /metrics` | Prometheus (prom-client); CI exige `http_requests_total` | `200` texto exposition |

```bash
curl -fsS http://localhost:3000/health/live
curl -fsS http://localhost:3000/health/ready
curl -fsS http://localhost:3000/metrics | grep http_requests_total
```

Sempre enviar/preservar `x-correlation-id` (gerado se ausente); incluí-lo no chamado de suporte.

## 2. Diagnóstico rápido

| Sintoma | Causa provável | Ação |
|---|---|---|
| `/live` 200, `/ready` 503 `database:down` | arquivo SQLite inacessível (permissão/disco), `DATABASE_URL_SQLITE` errada ou migration pendente | checar `DATABASE_URL_SQLITE`; permissão de `prisma/sqlite/aurumbit.db`; `pnpm sqlite:migrate`; `journalctl -u aurum-api --tail=100` |
| `/live` 200, `/ready` 200 com `dlq.warn: true` | jobs pendentes na DLQ | `GET /v1/admin/dlq?queue=`; corrigir a causa e fazer replay auditado |
| `/live` sem resposta | api crashou / porta ocupada | `journalctl -u aurum-api --tail=200` (procurar `FATAL`); `lsof -i :3000`; `systemctl restart aurum-api` |
| `/metrics` sem `http_requests_total` | Interceptor de métricas não registrado | verificar registro do middleware em `apps/api`; `pnpm build` + restart |
| Tudo 200 mas CI e2e falha | `.env` divergente do `.env.example` | `diff .env .env.example` (sem vazar segredos no log); recompor segredos via gerenciador |

## 3. Timeouts e degradação

- O probe do banco no `/ready` tem timeout ~2 s: lentidão vira `down`, não trava o endpoint.
- A DLQ **nunca** derruba o readiness sozinha (`warn`, não 503) — o replay manual precisa do processo no LB.
- Smoke CI aguarda até ~5 min (`/health/ready` em loop); CD falha o deploy se o smoke não passar.

## 4. Pós-incidente

1. Anotar `x-correlation-id` + horário + payload do `/ready`.
2. Exportar logs dos processos (`journalctl -u aurum-api -u aurum-workers --since ...`).
3. Registrar em `audit.security.event` se houve indisponibilidade com impacto.
