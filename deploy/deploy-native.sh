#!/usr/bin/env bash
# deploy/deploy-native.sh — deploy SEM Docker (Fase 3).
# Assume: Node 22.5+, pnpm, Caddy nativo, usuário `aurum` e o banco SQLite local.
# Uso: sudo -u aurum bash deploy/deploy-native.sh [GIT_SHA]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SHA="${1:-$(git rev-parse --short HEAD)}"

log() { echo "[deploy-native] $*"; }

log "pull (sha=$SHA)"
git fetch --all --tags
git checkout --detach "$SHA"

log "install"
pnpm install --frozen-lockfile

log "prisma client (SQLite)"
pnpm sqlite:generate

log "build"
pnpm build:api
pnpm build:workers
FORCE_STANDALONE=1 pnpm --filter @aurum/admin build
FORCE_STANDALONE=1 pnpm --filter @aurum/portal build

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
