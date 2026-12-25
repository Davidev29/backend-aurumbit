#!/usr/bin/env bash
# deploy/deploy-native.sh — deploy nativo (systemd + Caddy, sem Docker).
# Assume: Node 22.5+, pnpm, Caddy nativo, usuário `aurum` e o banco SQLite local.
# Uso: sudo -u aurum bash deploy/deploy-native.sh [GIT_SHA]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SHA="${1:-$(git rev-parse --short HEAD)}"

log() { echo "[deploy-native] $*"; }

load_env() {
  local f
  for f in /etc/aurum/aurum.env "$ROOT/.env"; do
    if [ -f "$f" ]; then
      log "carregando env: $f"
      set -a
      # shellcheck disable=SC1090
      . "$f"
      set +a
      return 0
    fi
  done
  log "AVISO: nenhum env encontrado (/etc/aurum/aurum.env ou $ROOT/.env); seguindo com ambiente atual"
}

copy_next_standalone_assets() {
  local app="$1"
  local src="$ROOT/apps/$app"
  local dest="$src/.next/standalone/apps/$app"
  if [ ! -d "$dest" ]; then
    echo "[deploy-native] ERRO: standalone não encontrado em $dest" >&2
    exit 1
  fi
  mkdir -p "$dest/.next"
  rm -rf "$dest/.next/static"
  cp -r "$src/.next/static" "$dest/.next/static"
  rm -rf "$dest/public"
  if [ -d "$src/public" ]; then
    cp -r "$src/public" "$dest/public"
  fi
  log "standalone assets copiados: $app"
}

log "pull (sha=$SHA)"
git fetch --all --tags
git checkout --detach "$SHA"

load_env

log "install"
pnpm install --frozen-lockfile

log "prisma client (SQLite)"
pnpm sqlite:generate

log "build"
pnpm build:api
pnpm build:workers
FORCE_STANDALONE=1 pnpm --filter @aurum/admin build
FORCE_STANDALONE=1 pnpm --filter @aurum/portal build

log "copiando assets standalone (Next)"
copy_next_standalone_assets admin
copy_next_standalone_assets portal

log "migrate (SQLite)"
pnpm exec prisma migrate deploy --schema prisma/sqlite/schema.prisma

log "restart services"
sudo systemctl restart aurum-api aurum-workers aurum-admin aurum-portal

log "smoke"
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/health/ready >/dev/null; then break; fi
  sleep 2
  [ "$i" = "30" ] && { echo "ready falhou"; exit 1; }
done
curl -fsS http://127.0.0.1:3000/health/live
echo
log "done (sha=$SHA)"
