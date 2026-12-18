#!/usr/bin/env bash
# deploy/scripts/print-verification-token.sh — wrapper do helper Node/Prisma.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exec node "$ROOT/deploy/scripts/print-verification-token.mjs" "$@"
