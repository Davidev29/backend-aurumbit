# Colocando em produção na VPS — guia simples e completo

> Para quem nunca subiu o sistema: subir a landing page, testar o fluxo de
> compra de verdade e operar o administrativo. O passo a passo detalhado vive
> em `docs/RUNBOOKS/deploy.md` (fonte normativa) — aqui está o caminho feliz,
> em ordem, sem pular nada. Todo bloco termina num **teste que prova que
> funcionou**.

## 0. O que você precisa ter em mãos

| Item | Onde conseguir | Para quê |
|---|---|---|
| VPS Ubuntu 24.04, 4 GB RAM (8 GB confortável) | sua provedora | rodar tudo |
| Domínio `aurumbit.com` com acesso ao DNS | seu registrador | landing + admin + API |
| Conta Asaas **produção** (API key + webhook secret) | painel Asaas, conta prod — nunca sandbox aqui | cobrar de verdade |
| Conta Resend + domínio verificado (SPF/DKIM/DMARC) | painel Resend | e-mails transacionais |
| Chave SSH (ed25519) no seu computador | `ssh-keygen -t ed25519` | acessar a VPS sem senha |

Regra de ouro: **nenhum segredo vai para git, chat ou log.** Senhas e chaves
vivem em arquivos `chmod 600` só na VPS (+ cópia cifrada fora dela).

## 1. Preparar a VPS (30–60 min, a maioria é espera do DNS)

**1.1.** 24–48h antes: baixe o TTL do DNS para 300s nos 3 hosts
(`aurumbit.com`, `admin.aurumbit.com`, `api.aurumbit.com`) e configure
SPF/DKIM/DMARC do Resend. Sem isso, nada adiante funciona bem.

```bash
# Da SUA máquina — teste que prova:
dig +short aurumbit.com | head -3
dig TXT aurumbit.com +short            # espera: v=spf1 ... resend
dig TXT resend._domainkey.aurumbit.com +short
dig TXT _dmarc.aurumbit.com +short
```

**1.2.** Primeiro acesso + proteção (na VPS, como root) — detalhes em
`docs/RUNBOOKS/deploy.md` §2:

```bash
ssh root@SEU_IP_DA_VPS
git clone <URL-DO-REPO> /opt/aurum && cd /opt/aurum
bash deploy/scripts/harden-vps.sh --dry-run     # só mostra o que faria
# Na SUA máquina: ssh-keygen -lf ~/.ssh/id_ed25519.pub  → copie o fingerprint
ALLOW_SSH_KEY="SHA256:..." bash deploy/scripts/harden-vps.sh --apply
ufw status verbose            # espera: só 22/80/443 ALLOW
```

> Mantenha uma segunda sessão SSH aberta antes do `--apply`. Se algo falhar,
> restaure com o backup que o próprio script guarda.

**1.3.** Runtime + swap (Node 22, pnpm, Caddy) — comandos no
`docs/RUNBOOKS/deploy.md` §3. Teste que prova: `node -v && pnpm -v && caddy version`.

## 2. Subir a landing page (portal) + API + admin

**2.1.** Gere o ambiente de produção (segredos fortes, nunca reuse os de dev):

```bash
cd /opt/aurum
bash deploy/scripts/gen-prod-env.sh
chmod 600 .env
# Complete no arquivo gerado (do cofre): ASAAS_API_KEY/WEBHOOK_SECRET (prod),
# RESEND_API_KEY e o caminho da mestra de licença (LICENSE_MASTER_KEY_PATH).
```

**2.2.** Instale, gere o Prisma Client, faça build, migre e semeie:

```bash
pnpm install --frozen-lockfile
pnpm sqlite:generate
pnpm build
npx prisma migrate deploy --schema prisma/sqlite/schema.prisma
bash deploy/scripts/seed-prod.sh
```

**2.3.** Suba os serviços (systemd) e o edge (Caddy):

```bash
cp deploy/systemd/aurum-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now aurum-api aurum-workers aurum-admin aurum-portal

cp deploy/caddy/Caddyfile /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

**Teste que prova:**

```bash
curl -fsS http://127.0.0.1:3000/health/live     # 200
curl -fsS http://127.0.0.1:3000/health/ready    # 200 {status:ok,database:up,dlq}
systemctl status aurum-api aurum-workers aurum-admin aurum-portal --no-pager
```

## 3. DNS + TLS

Só depois do local verde: aponte os 3 hosts para o IP da VPS e valide.

```bash
curl -sI https://aurumbit.com/ | head -3                # 200
curl -sI https://www.aurumbit.com/ | grep -i location   # redirect → apex
curl -sI https://api.aurumbit.com/health/live | head -1 # 200
```

Se o TLS não emitir: `journalctl -u caddy --tail=100` (porta 80/443 aberta?
DNS já propagou?).

## 4. Testar de verdade (fluxo de compra)

```bash
bash deploy/scripts/smoke-prod.sh
# cobre: home 200, #produtos com dados da API, checkout mínimo + estorno,
# re-entrega de webhook duplicado → DUPLICATE sem 2ª cobrança/licença,
# login admin, /health/live
```

Confirme a URL de webhook no painel Asaas **produção** e faça uma compra
mínima real com estorno antes de divulgar.

## 5. Operar no dia a dia

| Ação | Comando |
|---|---|
| Ver logs | `journalctl -u aurum-api -f` (troque a unit por workers/admin/portal) |
| Reiniciar | `systemctl restart aurum-api` |
| Deploy de mudança | `sudo -u aurum bash deploy/deploy-native.sh <SHA>` |
| Backup | cron do §7 de `deploy.md` (arquivo SQLite cifrado + off-VPS) |
| DLQ | `GET /v1/admin/dlq` + replay auditado no admin |
| API 503 no `/ready` | `journalctl -u aurum-api --tail=100`; migração pendente → `pnpm sqlite:migrate` |

**Teste que prova** que o deploy foi bom: `curl -fsS https://api.aurumbit.com/health/ready`
e o smoke do §4 verdes.
