# Troubleshooting

Common Vantage failure modes, with the symptom, cause, and fix for each. For all flags and defaults, see [docs/cli-reference.md](cli-reference.md).

## Port already in use

**Symptom:** Recording exits with `[ERROR] Port 6789 is already in use! A previous record session is still running. Please stop it or kill the process on port 6789 first.` Replay may fail to reach your app if the app port is taken by a different process.

**Cause:** Another process is listening on the record port (default `6789`) or on your app port (default `3000`, from `app_port`).

**Fix:** Find the process holding the port and stop it, or pick a different port:

```bash
# Windows
netstat -ano | findstr :6789
# macOS / Linux
lsof -i :6789
```

```bash
# Use a different record port
vantage record --port 6790

# Reverse-proxy to your app on another port
vantage record --proxy 5000
```

Set `record_port` and `app_port` in `.vantage/vantage.config.yaml` to make the change permanent:

```yaml
app_port: 3001
record_port: 6790
```

The Express SDK middleware follows `record_port`. If you use `--port` and start the app yourself, without `-c`, start it with `VANTAGE_RECORD_PORT=6790` too.

When replaying a non-default app port, pass `--target` explicitly: `vantage test --target http://127.0.0.1:3001`.

## Invalid config

**Symptom:** Any command stops with exit code `1` and a list of what is wrong in the config:

```text
[ERROR] Invalid .vantage/vantage.config.yaml:
  - app_port: expected a number, got string
  - noise.body_field: unknown key (known here: headers, body_fields, smart_masking, ignore_paths)
```

**Cause:** `.vantage/vantage.config.yaml` has a key that Vantage does not know, a value of the wrong type, or a container without `type` or `env_var`.

**Fix:** Correct each key in the list. A number has no quotes (`app_port: 3000`), and a list needs brackets or dashes even for one value (`body_fields: [created_at]`). A section you leave out, or leave empty, keeps its defaults.

## Target app does not start

**Symptom:** `vantage record -c` or `vantage test -c` stops with `[ERROR] Target app exited with code 1 before becoming ready: "npm run dev"`, or `vantage test -c` stops with `[ERROR] Target app did not become ready at http://localhost:3000 within 3s: "npm run dev"`.

**Cause:** The start command failed (its own error stands above the message), another process holds the app port, or the app needs longer than `--delay` or listens at another address than `--target`.

**Fix:** Run the command alone to see it work, stop the other process, or give the app more time and the right address:

```bash
vantage test -c "npm run dev" --delay 10 --target http://127.0.0.1:3001
```

## Docker not running

**Symptom:** Recording or replay fails to start containers with `[ERROR] Failed to start containers: ...` (Testcontainers cannot connect to the Docker daemon).

**Cause:** The config has a `containers:` section (PostgreSQL/MongoDB), and Testcontainers requires a running Docker daemon.

**Fix:** Start Docker Desktop (or your Docker daemon) and retry the command. If your app does not need an ephemeral database, remove the `containers:` block from `.vantage/vantage.config.yaml` — configs without `containers:` do not need Docker at all. See [docs/cli-reference.md](cli-reference.md) for config details and [examples/fastapi/README.md](../examples/fastapi/README.md) for a config without containers.

## Empty or missing test set

**Symptom:** `No test sets found. Run "vantage record" first.`, `Test set "test-set-3" not found.` or `No test cases in test-set-1.` With `--ci`, `vantage test` prints it as an `[ERROR]` and exits with `1`.

**Cause:** There is no recording in `.vantage/` yet, `--test-set` names a set that has not been recorded, or the newest set is empty because `vantage record` was stopped before the first request.

**Fix:** Check what exists and record traffic first:

```bash
vantage list
vantage record -c "npm run dev" --proxy 3000
```

Fixtures live under `.vantage/test-set-*/tests/*.yaml` (for example `.vantage/test-set-0/`). If you are replaying a specific set, confirm its exact name with `vantage list` and pass `--test-set test-set-0`.

## `MISSING_REPLAY_SECRET`

**Symptom:** Replay stops with `MISSING_REPLAY_SECRET: cannot replay, required secret environment variable(s) not set: ... No request was sent.`

**Cause:** A redacted placeholder (`__VANTAGE_REDACTED__`) in a fixture is mapped in `replay.secrets` to an environment variable that is unset or empty. Replay fails on purpose before sending any request.

**Fix:** Set the mapped variable in your shell or CI, using a fake value for local testing:

```yaml
replay:
  secrets:
    headers.authorization: VANTAGE_AUTH_TOKEN
    body.password: VANTAGE_PASSWORD
```

```bash
VANTAGE_AUTH_TOKEN="Bearer demo-secret-token" vantage test --ci --target http://127.0.0.1:3000
```

See [Replay secret injection](cli-reference.md#replay-secret-injection) for supported placeholder paths and limits.

## Requests to localhost going through a proxy

**Symptom:** Local replay or exported tests fail with connection errors, time out, or hit an unexpected host even though the app is running locally.

**Cause:** `HTTP_PROXY` / `http_proxy` is set in the environment, so HTTP clients route `localhost` requests through that proxy instead of `127.0.0.1`.

**Fix:** Bypass the proxy for local addresses and prefer `127.0.0.1` over `localhost`:

```bash
export NO_PROXY=127.0.0.1,localhost
export no_proxy=127.0.0.1,localhost
vantage test --target http://127.0.0.1:3000
```

For exported pytest tests, set `NO_PROXY` before `pytest` (see [examples/fastapi/README.md](../examples/fastapi/README.md)).

## Redacted values in fixtures

**Symptom:** A recorded `.vantage/test-set-*/tests/*.yaml` fixture or generated curl contains `__VANTAGE_REDACTED__` where a token or password used to be.

**Cause:** This is expected: Vantage redacts credentials by default before saving anything. On replay, mapped placeholders are restored from environment variables; unmapped placeholders are stripped and never sent literally.

**Fix:** Nothing to fix for newly recorded fixtures — keep them redacted and commit them. To restore a placeholder during replay, add a `replay.secrets` mapping as shown above. To scan older recordings made before redaction existed (or with it disabled), run:

```bash
vantage doctor --check-recordings          # report file + field only, exits 1 on findings
vantage doctor --check-recordings --fix    # rewrite flagged fixtures with placeholders
```

See [vantage doctor --check-recordings](cli-reference.md#vantage-doctor---check-recordings---fix) for what the heuristic scan covers. Sanitizing does not un-leak a secret: if a real credential was committed or shared, rotate it.
