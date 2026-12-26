# Vantage + FastAPI sample

A tiny stateful FastAPI tasks API proving Vantage is language-agnostic: no
Python SDK, no code changes, just HTTP traffic through the Vantage proxy.

It deliberately includes the awkward bits real APIs have: generated
`created_at` timestamps (masked via `noise.body_fields` in
`.vantage/vantage.config.yaml`), stateful CRUD so replay order matters, and
an authenticated route so you can see recording-safety redaction working on
a Python app. Ids are deterministic (`task-1`) on a fresh app, so the
recorded `PATCH /tasks/task-1` replays against the same path.

## Setup

```bash
cd examples/fastapi
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
npm install -g vantage-cli   # if not already installed
```

## Replay the committed recording

Sanitized fixtures are already committed in `.vantage/test-set-0/`. The
recorded `Authorization` header is stored only as `__VANTAGE_REDACTED__`;
replay injects the real value from the environment (see `replay.secrets`
in `.vantage/vantage.config.yaml`):

```bash
VANTAGE_AUTH_TOKEN="Bearer demo-secret-token" \
  vantage test --ci -c "uvicorn main:app --port 8000" --delay 3 --target http://127.0.0.1:8000
```

Expected: `Results: 5 passed, 0 failed, 5 total`. Replay always starts a
fresh app, so the in-memory store is empty. If the CLI leaves uvicorn
running after the summary, Ctrl-C it before the next run.

## Record it yourself

```bash
rm -rf .vantage/test-set-0 .vantage/reports
vantage record -c "uvicorn main:app --port 8000" --proxy 8000
# in another terminal (traffic goes through the proxy on :6789):
bash seed.sh
# Ctrl-C the recorder when done
```

Check `.vantage/test-set-0/tests/patch-tasks-task-1-1.yaml`: the
authorization header is `__VANTAGE_REDACTED__`, never the raw token.

## Export to pytest

```bash
vantage export --format pytest --out ./tests
uvicorn main:app --port 8000 &   # fresh app, empty store
pytest tests/ -q                 # 5 passed
kill %1
```

The committed `tests/test_test_set_0.py` is that export with two ownership
tweaks: `BASE_URL` and the authorization header read from the environment
(`BASE_URL`, `VANTAGE_AUTH_TOKEN`) instead of hard-coded values. If your
shell routes localhost through a proxy, add
`NO_PROXY=127.0.0.1,localhost` before `pytest`.
