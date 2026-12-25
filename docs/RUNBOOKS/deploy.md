# Runbook — Deploy produção single-VPS (nativo: systemd + Caddy)

Do zero ao verde por um terceiro, só com este doc. Sem segredos aqui — nunca
commite IPs, chaves ou senhas; `.env` prod tem `chmod 600` e fica só na VPS
(+ cópia cifrada off-VPS, §6).

Convenção: `VPS_IP` = IP da VPS, trabalho como `root` ou usuário com sudo,
repo em `/opt/aurum`, serviço rodando como usuário `aurum`. Todo passo termina
num **gate com assert copiável**: se o assert falha, PARE e diagnostique antes
de avançar.

## 1. Pré-requisitos — 24–48h ANTES (janela que não dá p/ apressar)

VPS: **Ubuntu 24.04**, piso **4 GB RAM** / confortável **8 GB**.
DNS: baixar TTL para **300s** nos 3 hosts (`aurumbit.com`, `admin.`,
`api.`) com 24–48h de antecedência (rollback rápido, §9).
E-mail transacional (Resend) na mesma janela — sem SPF/DKIM/DMARC,
nada sai:

```bash
# Gate 1 — TTL 300 visível (execute da sua máquina):
dig +short aurumbit.com | head -3
dig TXT aurumbit.com +short      # espera: v=spf1 ... resend
dig TXT resend._domainkey.aurumbit.com +short
dig TXT _dmarc.aurumbit.com +short
```

## 2. Primeiro acesso + hardening

```bash
ssh root@VPS_IP
test -f deploy/scripts/harden-vps.sh || { echo "FAIL: harden-vps.sh ausente"; exit 1; }
bash deploy/scripts/harden-vps.sh --dry-run   # lê, confere, só depois aplica
```

O dry-run só imprime. Para aplicar, o script exige prova de acesso por
chave (`ALLOW_SSH_KEY` = fingerprint da sua chave) — sem isso ele aborta
de propósito (travar-se fora do SSH é irreversível sem console):

```bash
ssh-keygen -lf ~/.ssh/id_ed25519.pub   # na SUA máquina → copie o fingerprint
ALLOW_SSH_KEY="SHA256:..." bash deploy/scripts/harden-vps.sh --apply
```

```bash
# Gate 2 — hardening verde:
ufw status verbose            # só 22/80/443 ALLOW, resto deny
grep -qx "PasswordAuthentication no" /etc/ssh/sshd_config && echo SSH-OK
timedatectl | grep -i "synchronized: yes"   # NTP obrigatório — ver §10
```

> SSH numa sessão separada aberta antes do apply. Se algo falhar,
> restaure com `cp /etc/ssh/sshd_config.bak /etc/ssh/sshd_config &&
> systemctl reload sshd`.

## 3. Runtime + swap

```bash
# Node 22 LTS + pnpm + Caddy (Ubuntu 24.04):
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs caddy git curl
corepack enable && corepack prepare pnpm@9 --activate

# Swap (4 GB piso / 8 GB confortável — sem swap o OOM mata os processos):
fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
grep -q /swapfile /etc/fstab || echo "/swapfile none swap sw 0 0" >> /etc/fstab
```

> Aviso: `fallocate` falha em alguns filesystems (ex. XFS com
> reflink/ZFS) — o `|| dd` acima é o fallback. `swapon` em VPS com
> OpenVZ/LXC pode ser bloqueado pelo host: se `swapon` falhar, suba o
> plano da VPS em vez de seguir sem swap.

```bash
# Gate 3:
node -v && pnpm -v && caddy version
free -h | grep -i swap && swapon --show
```

## 4. Clone → .env prod → build → migrate → seed

```bash
useradd --system --create-home --home-dir /opt/aurum aurum 2>/dev/null || true
install -d -o aurum -g aurum /opt/aurum /var/lib/aurum /etc/aurum
git clone <URL-DO-REPO> /opt/aurum && chown -R aurum:aurum /opt/aurum
sudo -u aurum -H bash -lc 'cd /opt/aurum && bash deploy/scripts/gen-prod-env.sh'
```

O script gera `.env.prod.new` (raiz do repo) + a master key em
`deploy/secrets/license-master-key.new` (chmod 600). Complete os `TROCAR_*`
(Asaas/Resend) no cofre e então instale os arquivos canônicos:

```bash
install -m 600 -o aurum -g aurum /opt/aurum/.env.prod.new /etc/aurum/aurum.env
install -m 600 -o aurum -g aurum /opt/aurum/deploy/secrets/license-master-key.new /etc/aurum/license-master-key
```

Confira manualmente no `/etc/aurum/aurum.env`: `ADMIN_DEV_OPEN` **ausente**,
`CORS_ORIGIN` prod, `NEXT_PUBLIC_API_URL=https://api.aurumbit.com`,
Asaas **prod** (nunca sandbox aqui). **Checkpoint one-way door: copie
`/etc/aurum/aurum.env` + `/etc/aurum/license-master-key` cifrados para fora
da VPS ANTES da primeira licença real** — perdê-la é irreversível (licenças
emitidas ficam indecifráveis).

```bash
# Gate 4 — boot sem fail-fast + segredos fora do git:
grep -q ADMIN_DEV_OPEN /etc/aurum/aurum.env && { echo "FAIL: ADMIN_DEV_OPEN presente"; exit 1; } || echo ENV-OK
cd /opt/aurum && git status --short | grep -q ".env" && { echo "FAIL: .env rastreável/solto"; exit 1; } || echo GIT-OK
```

Na ordem (nunca pule migrate/seed). O env precisa estar carregado para
`prisma migrate`/seed e os `NEXT_PUBLIC_*` precisam estar no ambiente do build:

```bash
cd /opt/aurum
sudo -u aurum -H bash -lc 'set -a; . /etc/aurum/aurum.env; set +a; cd /opt/aurum && pnpm install --frozen-lockfile'
sudo -u aurum -H bash -lc 'set -a; . /etc/aurum/aurum.env; set +a; cd /opt/aurum && pnpm sqlite:generate'
sudo -u aurum -H bash -lc 'set -a; . /etc/aurum/aurum.env; set +a; cd /opt/aurum && pnpm build:api && pnpm build:workers && FORCE_STANDALONE=1 pnpm --filter @aurum/admin build && FORCE_STANDALONE=1 pnpm --filter @aurum/portal build'
# copiar assets do Next standalone (obrigatório no monorepo)
sudo -u aurum -H bash -lc 'cd /opt/aurum && for app in admin portal; do dest=apps/$app/.next/standalone/apps/$app; mkdir -p "$dest/.next"; rm -rf "$dest/.next/static" "$dest/public"; cp -r "apps/$app/.next/static" "$dest/.next/static"; [ -d "apps/$app/public" ] && cp -r "apps/$app/public" "$dest/public"; done'
sudo -u aurum -H bash -lc 'set -a; . /etc/aurum/aurum.env; set +a; cd /opt/aurum && npx prisma migrate deploy --schema prisma/sqlite/schema.prisma'
sudo -u aurum -H bash -lc 'set -a; . /etc/aurum/aurum.env; set +a; cd /opt/aurum && SEED_ADMIN_PASSWORD="$SEED_ADMIN_PASSWORD" bash deploy/scripts/seed-prod.sh'   # admin + catálogo mínimo
```

## 5. Serviços systemd

As units vivem em `deploy/systemd/` (`aurum-api`, `aurum-workers`,
`aurum-admin`, `aurum-portal`). Todas usam `EnvironmentFile=/etc/aurum/aurum.env`
(chmod 600, dono `aurum`).

```bash
cp /opt/aurum/deploy/systemd/aurum-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now aurum-api aurum-workers aurum-admin aurum-portal
```

> Nota: `deploy/deploy-native.sh` faz pull+build+migrate+restart+smoke. Para
> usar o restart via script, o usuário `aurum` precisa de permissão sudo
> restrita para `systemctl restart aurum-*` (ou execute o restart como root).

```bash
# Gate 5 — processos de pé e API pronta:
systemctl status aurum-api aurum-workers aurum-admin aurum-portal --no-pager
curl -fsS http://127.0.0.1:3000/health/ready   # 200 {status:ok,database:up,dlq}
```

Deploy de uma mudança depois disso: `sudo -u aurum bash deploy/deploy-native.sh <SHA>`
(pull + install + build + migrate + restart + smoke).

## 6. Pré-DNS → corte → TLS → smoke

DNS é o ÚLTIMO passo, não o primeiro — valide tudo com `--resolve`
antes de trocar qualquer registro:

```bash
test -f deploy/scripts/pre-dns-check.sh || { echo "FAIL: pre-dns-check.sh ausente"; exit 1; }
bash deploy/scripts/pre-dns-check.sh --resolve
# equivale a: curl --resolve aurumbit.com:443:VPS_IP https://aurumbit.com/ etc. p/ os 3 hosts
```

Só com o `--resolve` verde: aponte os 3 hosts p/ `VPS_IP`, instale o edge e
valide os certificados:

```bash
cp /opt/aurum/deploy/caddy/Caddyfile /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

```bash
# Gate 6 — TLS:
curl -sI https://aurumbit.com/ | head -3                    # 200
curl -sI https://www.aurumbit.com/ | grep -i location       # redirect → apex
curl -sI https://api.aurumbit.com/health/live | head -1     # 200
echo | openssl s_client -connect aurumbit.com:443 2>/dev/null | openssl x509 -noout -dates
```

Smoke pós-deploy + URL de webhook confirmada no painel Asaas **prod**:

```bash
test -f deploy/scripts/smoke-prod.sh || { echo "FAIL: smoke-prod.sh ausente"; exit 1; }
bash deploy/scripts/smoke-prod.sh
# cobre: home 200, #produtos com dados da API, checkout mínimo + estorno,
# re-entrega de webhook duplicado → DUPLICATE sem 2ª cobrança/licença,
# login admin, /health/live
```

```bash
# Gate 7 — smoke verde + monitores externos (UptimeRobot/Better Stack nos 3 hosts):
curl -fsS https://api.aurumbit.com/health/live
# painel do monitor: 3 hosts UP
```

## 7. Backup do banco + dead-man

Backup = DR, não cópia local. O banco é o arquivo SQLite
(`prisma/sqlite/aurumbit.db`): `deploy/scripts/sqlite-backup.sh` faz a cópia
consistente com WAL (`VACUUM INTO`), roda `integrity_check`, comprime e (com
`AGE_RECIPIENT`) cifra, aplicando retenção de 14d. O cron envia off-VPS
(`rclone` → S3/B2) e inclui `.env` + a mestra de licença
(`LICENSE_MASTER_KEY_PATH`) cifrados. Dead-man switch (Healthchecks.io ou
similar): o cron pinga ao final; sem ping em 24h → alerta.

```bash
# crontab (usuário aurum): backup diário + envio externo
15 3 * * * /opt/aurum/deploy/scripts/sqlite-backup.sh >> /var/log/aurum-backup.log 2>&1 && \
  rclone sync /var/backups/aurum remote:aurum-backups/ && curl -fsS https://hc-ping.com/<uuid> || true
```

```bash
# Gate 8 — backup do dia local + remoto + probe semanal agendado:
ls -lh /var/backups/aurum/ | tail -3
rclone ls remote:aurum-backups/ | tail -3
crontab -l | grep -E "backup|disk-check|restore"
```

Cron de disco — alerta WARN (exit 2) acima de 80%:

```bash
bash deploy/scripts/disk-check.sh; echo "exit=$?"
(crontab -l 2>/dev/null; echo "*/30 * * * * /opt/aurum/deploy/scripts/disk-check.sh >> /var/log/aurum-disk.log 2>&1") | crontab -
```

Simule a falha uma vez (mate o cron por 1 dia / pause o ping) e
confirme que o dead-man dispara — monitor não testado é decoração.

## 8. Rollback (reversível sem checkpoint — TTL 300 ajuda)

| Ação | Comando |
|---|---|
| App por tag anterior (SHAs retidos) | `cd /opt/aurum && git checkout <SHA-anterior> && sudo -u aurum bash deploy/deploy-native.sh <SHA-anterior>` |
| Caddy | `caddy reload --config /etc/caddy/Caddyfile` (valide antes: `caddy validate`) |
| Banco | restaurar o arquivo SQLite do backup mais recente (pare os serviços antes) |
| DNS | reverta os 3 A-records; com TTL 300 propaga em minutos |

```bash
# Gate 9 pós-rollback: repita Gates 5–7 (ready + smoke).
```

## 9. Clock-skew — NTP é obrigatório, não perfume

Billing e webhooks quebram com relógio dessincronizado: assinatura/
janela do webhook Asaas rejeita, `paidAt` diverge do banco (→ `REJECTED`
em massa no runbook de billing), reconciliação acusa divergência
fantasma. Por isso chrony + `timedatectl set-ntp true` estão no
harden-vps.sh, não como opcional:

```bash
# Gate 10 — relógio são:
timedatectl | grep -iE "NTP|synchronized"
chronyc tracking | grep -i "system time"
```

| Sintoma | Ação |
|---|---|
| `REJECTED` em massa logo após boot | `chronyc tracking` — offset alto? aguarde sync e faça replay manual (runbook billing §5) |
| `synchronized: no` persistente | provedora bloqueia NTP (porta 123 UDP)? abra no painel dela ou use `pool` alternativo no chrony |

## 10. `NEXT_PUBLIC_*` — assadas no build, rebuild obrigatório

Portal/admin rodam `next start`: toda troca de `NEXT_PUBLIC_*`
exige **rebuild** (`pnpm build`) + restart dos serviços. Nunca edite
o valor só no `.env` e espere efeito. Variáveis afetadas:

```bash
grep -rhoE "NEXT_PUBLIC_[A-Z_]+" apps/portal apps/admin --include="*.ts*" | sort -u
# ex.: NEXT_PUBLIC_API_URL, NEXT_PUBLIC_SITE_URL
```

## 11. Checklist "terceiro executa só pelo doc"

- [ ] Cada comando acima é copiável (troque só `VPS_IP`, fingerprints, URL do repo).
- [ ] Cada gate tem assert com saída esperada explícita.
- [ ] One-way doors com checkpoint humano: corte DNS (§6), Asaas prod +
      primeira cobrança mínima com estorno (§6), mestra de licença
      (`LICENSE_MASTER_KEY_PATH`) off-VPS (§4), purge só com backup/restore recorrente
      (não ligue purge nesta fase).
- [ ] Pós-verde: troque a senha do admin demo no primeiro login, confirme
      reboot (`reboot` em janela + Gates 5–7 verdes sozinhos).
