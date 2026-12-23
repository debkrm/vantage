#!/usr/bin/env bash
# Full-loop e2e: record traffic against the DB-backed sample app running
# on an ephemeral PostgreSQL container, then replay it against a fresh
# container through the CLI in CI mode. Requires Docker.
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG=".vantage/vantage.config.yaml"
BACKUP=""
if [ -f "$CONFIG" ]; then
  BACKUP="$(mktemp)"
  cp "$CONFIG" "$BACKUP"
fi

cleanup() {
  [ -n "${RECORD_PID:-}" ] && kill -INT "$RECORD_PID" 2>/dev/null || true
  pkill -f "sample-app/db-server.ts" 2>/dev/null || true
  if [ -n "$BACKUP" ]; then
    cp "$BACKUP" "$CONFIG"
    rm -f "$BACKUP"
  fi
}
trap cleanup EXIT

mkdir -p .vantage
cat > "$CONFIG" <<'YAML'
version: 1
app_port: 3002
record_port: 6789
noise:
  headers:
    - Date
    - ETag
    - Content-Length
  body_fields:
    - id
containers:
  - type: postgresql
    env_var: DATABASE_URL
YAML

echo "== Recording against DB sample app (ephemeral Postgres) =="
node dist/cli.js record -c "npx tsx sample-app/db-server.ts" > /tmp/vantage-record-db.log 2>&1 &
RECORD_PID=$!

for i in $(seq 1 60); do
  curl -sf http://127.0.0.1:3002/api/todos > /dev/null && break
  sleep 1
done
curl -sf http://127.0.0.1:3002/api/todos > /dev/null
curl -sf -X POST http://127.0.0.1:3002/api/todos \
  -H 'content-type: application/json' \
  -d '{"title":"CI DB smoke test"}' > /dev/null
curl -sf http://127.0.0.1:3002/api/todos > /dev/null
sleep 2
kill -INT "$RECORD_PID" 2>/dev/null || true
wait "$RECORD_PID" 2>/dev/null || true
RECORD_PID=""
pkill -f "sample-app/db-server.ts" 2>/dev/null || true
sleep 1

echo "== Replaying against a fresh Postgres container =="
if ! node dist/cli.js test --ci -c "npx tsx sample-app/db-server.ts" --delay 5 --target http://127.0.0.1:3002; then
  echo "== Record log =="
  cat /tmp/vantage-record-db.log || true
  echo "== Latest test report =="
  ls -t .vantage/reports/*/report.json 2>/dev/null | head -1 | xargs cat || true
  exit 1
fi
