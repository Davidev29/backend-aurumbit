#!/usr/bin/env bash
# deploy/scripts/sqlite-backup.sh — backup consistente do banco SQLite (WAL).
#
# Uso: bash deploy/scripts/sqlite-backup.sh
# Env:
#   DATABASE_URL_SQLITE     default file:./aurumbit.db (relativo a prisma/sqlite/)
#   BACKUP_DIR              default /var/backups/aurum
#   BACKUP_RETENTION_DAYS   default 14
#   AGE_RECIPIENT           opcional: cifra com `age -r` quando definido
#
# A cópia usa `VACUUM INTO` (transacional: enxerga um snapshot consistente,
# sem copiar o WAL pela metade) e roda `PRAGMA integrity_check` antes de
# comprimir. O envio off-VPS (rclone) e o dead-man switch ficam no cron.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RAW="${DATABASE_URL_SQLITE:-file:./aurumbit.db}"
DBFILE="${RAW#file:}"
case "$DBFILE" in
  /*) : ;;
  *) DBFILE="$ROOT/prisma/sqlite/$DBFILE" ;;
esac
OUT_DIR="${BACKUP_DIR:-/var/backups/aurum}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$OUT_DIR/aurumbit-$STAMP.db"

[ -f "$DBFILE" ] || { echo "ERRO: banco não encontrado: $DBFILE" >&2; exit 1; }
mkdir -p "$OUT_DIR"

# Cópia + verificação de integridade (node:sqlite já é requisito do runtime).
node - "$DBFILE" "$DEST" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const [src, dest] = process.argv.slice(2);
const db = new DatabaseSync(src);
try {
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
} finally {
  db.close();
}
const copy = new DatabaseSync(dest, { readOnly: true });
try {
  const check = copy.prepare('PRAGMA integrity_check').get();
  const value = Object.values(check ?? {})[0];
  if (value !== 'ok') {
    console.error(`ERRO: integrity_check = ${String(value)}`);
    process.exit(1);
  }
} finally {
  copy.close();
}
NODE

gzip -f "$DEST"
if [ -n "${AGE_RECIPIENT:-}" ] && command -v age >/dev/null 2>&1; then
  age -r "$AGE_RECIPIENT" -o "$DEST.gz.age" "$DEST.gz"
  rm -f "$DEST.gz"
  echo "OK: $DEST.gz.age"
else
  echo "OK: $DEST.gz"
fi

find "$OUT_DIR" -name 'aurumbit-*.db.gz*' -mtime +"$RETENTION_DAYS" -delete
echo "backups em $OUT_DIR (retenção ${RETENTION_DAYS}d):"
ls -1t "$OUT_DIR"/aurumbit-* 2>/dev/null | head -3 || true
