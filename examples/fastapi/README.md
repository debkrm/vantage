# Vantage + FastAPI sample

A tiny stateful FastAPI tasks API proving Vantage is language-agnostic: no
Python SDK, no code changes, just HTTP traffic through the Vantage proxy.

It deliberately includes the awkward bits real APIs have: generated
`created_at` timestamps (masked via `noise.body_fields` in
`.vantage/vantage.config.yaml`), stateful CRUD so replay order matters, and
an authenticated route so you can see recording-safety redaction working on
a Python app. Ids are deterministic (`task-1`) on a fresh app, so the
recorded `PATCH /tasks/task-1` replays against the same path.

## Prerequisites

- Python 3.10+
- Node.js 22+ (the `vantage-cli` requirement)

```bash
cd examples/fastapi
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
npm install -g vantage-cli   # if not already installed
```

## 1. Replay the committed recording

Sanitized fixtures are already committed in `.vantage/test-set-0/`. The
recorded `Authorization` header is stored only as `__VANTAGE_REDACTED__`;
replay injects the real value from the environment (see `replay.secrets`
in `.vantage/vantage.config.yaml`). Vantage starts the app for you, so
don't run uvicorn separately:

```bash
VANTAGE_AUTH_TOKEN="Bearer demo-secret-token" \
  vantage test --ci -c "uvicorn main:app --port 8000" --delay 3 --target http://127.0.0.1:8000
```

Expected: `Results: 5 passed, 0 failed, 5 total`. Replay always starts a
fresh app, so the in-memory store is empty. If the CLI leaves uvicorn
running after the summary, Ctrl-C it before the next run.

## 2. Record it yourself

This is a two-terminal flow, and Vantage starts the app in terminal 1 —
don't start uvicorn yourself.

**Important: start from a fresh app.** The store is in memory and ids are
derived from it (`task-1`, `task-2`, ...). Recording against an
already-used server produces different ids and fixtures that won't match
the committed ones. Make sure no earlier uvicorn from this sample is still
running on port 8000 before you start.

```bash
# terminal 1 — Vantage starts the app and the proxy on :6789
rm -rf .vantage/test-set-0 .vantage/reports
vantage record -c "uvicorn main:app --port 8000" --proxy 8000
```

```bash
# terminal 2 — traffic goes through the proxy on :6789
bash seed.sh
```

Then Ctrl-C the recorder in terminal 1.

Expected: 5 requests recorded. Check
`.vantage/test-set-0/tests/patch-tasks-task-1-1.yaml`: the authorization
header is `__VANTAGE_REDACTED__`, never the raw token.

## 3. Export to pytest

```bash
vantage export --format pytest --out ./tests
uvicorn main:app --port 8000 &   # fresh app, empty store
VANTAGE_AUTH_TOKEN="Bearer demo-secret-token" pytest tests/ -q
kill %1                          # stop the background uvicorn
```

Expected: `5 passed`. If `kill %1` doesn't apply in your shell, stop
uvicorn with Ctrl-C in its terminal or `pkill -f "uvicorn main:app"`.
Always run pytest against a fresh app: a warm store already contains
`task-1`, so the create/list assertions won't match.

The committed `tests/test_test_set_0.py` is that export with two ownership
tweaks: `BASE_URL` and the authorization header read from the environment
(`BASE_URL`, `VANTAGE_AUTH_TOKEN`) instead of hard-coded values.
`VANTAGE_AUTH_TOKEN` is required, with no fallback, so a real token is
never hard-coded in tests. If your shell routes localhost through a
proxy, add `NO_PROXY=127.0.0.1,localhost` before `pytest`.
