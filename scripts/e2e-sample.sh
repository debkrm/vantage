#!/usr/bin/env bash
# End-to-end smoke test: record real traffic against the sample app,
# then replay it through the CLI in CI mode. No Docker needed: the
# sample app is in-memory and the default config has no containers.
set -euo pipefail
cd "$(dirname "$0")/.."

cleanup() {
  [ -n "${RECORD_PID:-}" ] && kill -INT "$RECORD_PID" 2>/dev/null || true
  pkill -f "sample-app/server.ts" 2>/dev/null || true
}
trap cleanup EXIT

echo "== Recording against sample app =="
node dist/cli.js record -c "npx tsx sample-app/server.ts" > /tmp/vantage-record.log 2>&1 &
RECORD_PID=$!

for i in $(seq 1 30); do
  curl -sf http://127.0.0.1:3001/api/todos > /dev/null && break
  sleep 1
done
curl -sf http://127.0.0.1:3001/api/todos > /dev/null
curl -sf -X POST http://127.0.0.1:3001/api/todos \
  -H 'content-type: application/json' \
  -d '{"title":"CI smoke test"}' > /dev/null
sleep 2
kill -INT "$RECORD_PID" 2>/dev/null || true
wait "$RECORD_PID" 2>/dev/null || true
RECORD_PID=""
pkill -f "sample-app/server.ts" 2>/dev/null || true
sleep 1

echo "== Recorded test cases =="
node dist/cli.js list

echo "== Replaying in CI mode =="
node dist/cli.js test --ci -c "npx tsx sample-app/server.ts" --delay 3 --target http://127.0.0.1:3001
