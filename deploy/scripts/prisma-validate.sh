#!/bin/sh
# deploy/scripts/prisma-validate.sh — valida os 9 schemas de domínio (SQLite).
# Uso: bash deploy/scripts/prisma-validate.sh  (exit 0 = 9/9 válidos)
set -e
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
PRISMA_VERSION="${PRISMA_VERSION:-6.8.0}"
DOMAINS="auth customers products access licensing billing finance audit communications"

# validate não conecta no banco, mas exige a var do datasource resolvida.
export DATABASE_URL_SQLITE="${DATABASE_URL_SQLITE:-file:./validate.db}"

cd "$ROOT" || exit 1
ok=0
for d in $DOMAINS; do
  echo "== validate prisma/$d =="
  npx -y "prisma@${PRISMA_VERSION}" validate --schema="prisma/$d/schema.prisma"
  ok=$((ok + 1))
done
echo "prisma-validate OK ($ok dominios)"
