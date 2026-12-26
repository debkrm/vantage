#!/usr/bin/env bash
# Send a realistic flow through the Vantage proxy (default :6789).
# Usage: bash seed.sh [base_url]
set -euo pipefail
BASE="${1:-http://localhost:6789}"

curl -s "$BASE/health"; echo
ID=$(curl -s -X POST "$BASE/tasks" -H 'content-type: application/json' \
  -d '{"title":"record this flow"}' | python3 -c 'import sys,json; print(json.load(sys.stdin)["id"])')
echo "created $ID"
curl -s "$BASE/tasks"; echo
# Auth header on purpose: the recorded fixture should show it redacted (v1.1).
curl -s -X PATCH "$BASE/tasks/$ID" -H 'authorization: Bearer demo-secret-token'; echo
curl -s "$BASE/tasks"; echo
