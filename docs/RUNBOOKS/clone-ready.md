# Runbook — clone→ready <10min

Valida o runtime **clone fresco → `/health/ready` 200 em <10min** no runtime
SQLite (sem serviço externo de banco/fila).

## 1. Pré-requisitos

- **Linux** (host ou VPS) com Node ≥ 22.5, pnpm 9, `git`, `curl`, `bash`.
- Portas livres: `3000` (api), `3001` (admin), `3002` (portal).
- ⚠️ **Windows (win32): não meça o build de prod aqui.** O build de prod roda no
  Linux (CI/VPS). No Windows use `pnpm` para dev/test normalmente.

## 2. Medição canônica (clone fresco real)

```bash
git clone --depth 1 <repo-url> /tmp/clone-ready && cd /tmp/clone-ready
cp .env.example .env
pnpm install --frozen-lockfile
pnpm sqlite:generate
pnpm sqlite:migrate
pnpm build
pnpm dev &
# em outro terminal, até o ready responder 200:
until curl -fsS http://localhost:3000/health/ready | grep -q '"status":"ok"'; do sleep 2; done
```

Anote o tempo de cada etapa: `clone → install → migrate → build → ready`.

## 3. CI

- Job `prod-config` (todo PR/push): `prisma-validate.sh` (9 schemas de domínio),
  `bash -n` nos scripts, lint/typecheck/test/build. Sem segredos, sem deploy.
- Job `clone-ready` (**só nightly / manual**): roda a medição em ambiente
  limpo. Nunca em PR/push — o número só vale em máquina limpa.

## 4. Resultado (registrar no report da fase)

| Data | Host (OS) | clone | install | migrate | build | ready | total | Veredito |
|---|---|---|---|---|---|---|---|---|
| _a preencher na VPS/Linux_ | | | | | | | | |

## 5. Falhas típicas

| Sintoma | Ação |
|---|---|
| `FAIL em 'ready'` | logs do dev (`pnpm dev`); `.env` foi criado de `.env.example`? `pnpm sqlite:migrate` rodou? |
| `FAIL em 'install'` | lockfile divergente do package.json → rode `pnpm install` e commite o `pnpm-lock.yaml` |
| Portas ocupadas | `lsof -i :3000` / pare a stack anterior antes de medir |
| `>=10min FAIL` legítimo | hardware fraco ou primeiro build sem cache; registrar número real no report — o gate é <10min |
