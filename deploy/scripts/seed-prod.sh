#!/usr/bin/env bash
# deploy/scripts/seed-prod.sh — wrapper do seed real (Node + Prisma/SQLite).
# Uso: SEED_ADMIN_PASSWORD=... bash deploy/scripts/seed-prod.sh
# Requer DATABASE_URL_SQLITE (ou o .env com ele) e o Prisma Client gerado.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exec node "$ROOT/deploy/scripts/seed-prod.mjs" "$@"
