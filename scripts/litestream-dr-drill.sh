#!/usr/bin/env bash
set -euo pipefail

# Litestream S3 Disaster Recovery Drill
# Verifies that a tenant Cloud Cell SQLite database can be restored from
# Tigris/S3 into an isolated temp directory and passes PRAGMA integrity_check.
#
# Usage:
#   CLOUD_CELL_LITESTREAM_BUCKET=... \
#   CLOUD_CELL_LITESTREAM_ENDPOINT=... \
#   CLOUD_CELL_LITESTREAM_ACCESS_KEY_ID=... \
#   CLOUD_CELL_LITESTREAM_SECRET_ACCESS_KEY=... \
#   ./scripts/litestream-dr-drill.sh <tenant-id>

TENANT_ID="${1:-}"
if [[ -z "$TENANT_ID" ]]; then
  echo "Usage: $0 <tenant-id> [s3-prefix]" >&2
  exit 1
fi

PREFIX="${2:-${CLOUD_CELL_LITESTREAM_PREFIX:-cells}}"
BUCKET="${CLOUD_CELL_LITESTREAM_BUCKET:?CLOUD_CELL_LITESTREAM_BUCKET is required}"
ENDPOINT="${CLOUD_CELL_LITESTREAM_ENDPOINT:?CLOUD_CELL_LITESTREAM_ENDPOINT is required}"
REGION="${CLOUD_CELL_LITESTREAM_REGION:-auto}"
ACCESS_KEY="${CLOUD_CELL_LITESTREAM_ACCESS_KEY_ID:?CLOUD_CELL_LITESTREAM_ACCESS_KEY_ID is required}"
SECRET_KEY="${CLOUD_CELL_LITESTREAM_SECRET_ACCESS_KEY:?CLOUD_CELL_LITESTREAM_SECRET_ACCESS_KEY is required}"

if ! command -v litestream >/dev/null 2>&1; then
  echo "litestream binary not found in PATH" >&2
  exit 1
fi

DRILL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/xopc-dr-drill-XXXXXX")"
cleanup() {
  rm -rf "$DRILL_DIR"
}
trap cleanup EXIT

DB_PATH="${DRILL_DIR}/xopc.db"
CFG_PATH="${DRILL_DIR}/litestream.yml"

cat >"$CFG_PATH" <<YAML
dbs:
  - path: ${DB_PATH}
    replicas:
      - type: s3
        bucket: ${BUCKET}
        path: ${PREFIX}/${TENANT_ID}/xopc.db
        endpoint: ${ENDPOINT}
        region: ${REGION}
        access-key-id: ${ACCESS_KEY}
        secret-access-key: ${SECRET_KEY}
        force-path-style: true
YAML

START_MS=$(node -e 'console.log(Date.now())')
litestream restore -config "$CFG_PATH" -o "$DB_PATH" "$DB_PATH"
END_MS=$(node -e 'console.log(Date.now())')

echo "Restored ${PREFIX}/${TENANT_ID}/xopc.db in $((END_MS - START_MS))ms"
ls -lh "$DB_PATH"

node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1], { readOnly: true });
try {
  const integrity = db.prepare("PRAGMA integrity_check").all();
  const ok = integrity.length === 1 && integrity[0].integrity_check === "ok";
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = '\''table'\'' AND name NOT LIKE '\''sqlite_%'\''").all().map(r => r.name);
  const counts = {};
  for (const t of ["sessions", "agents", "transcripts", "automations", "projects", "tasks"]) {
    if (tables.includes(t)) {
      counts[t] = db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;
    }
  }
  const schemaVersion = tables.includes("schema_meta")
    ? db.prepare("SELECT value FROM schema_meta WHERE key = '\''schema_version'\''").get()?.value ?? null
    : null;
  console.log(JSON.stringify({ ok, integrity, schemaVersion, tableCount: tables.length, counts }, null, 2));
  if (!ok) process.exit(2);
} finally {
  db.close();
}
' "$DB_PATH"
