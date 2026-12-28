<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/logo-white.png">
    <source media="(prefers-color-scheme: light)" srcset="./.github/assets/logo.png">
    <img src="./.github/assets/logo.png" alt="Vantage Logo" width="220" />
  </picture>
</p>

<h3 align="center">⚡️ API tests from real traffic, with zero code changes ⚡️</h3>

<p align="center">
  Record real HTTP traffic through a transparent proxy, replay it as deterministic
  regression tests against a fresh ephemeral database, and eject to native
  <code>jest</code> / <code>pytest</code> whenever you want.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/vantage-cli"><img src="https://img.shields.io/npm/v/vantage-cli?color=brightgreen&label=npm" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/vantage-cli"><img src="https://img.shields.io/npm/dm/vantage-cli?color=blue" alt="npm downloads" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/debkrm/vantage?color=brightgreen" alt="License: MIT" /></a>
  <a href="https://github.com/debkrm/vantage/stargazers"><img src="https://img.shields.io/github/stars/debkrm/vantage?style=flat&color=yellow" alt="GitHub stars" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <a href="https://github.com/debkrm/vantage/actions/workflows/ci.yml"><img src="https://github.com/debkrm/vantage/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://vantagecli.vercel.app/docs"><img src="https://img.shields.io/badge/docs-vantage-blue" alt="Documentation" /></a>
</p>

---

**Vantage** is a zero-code API testing tool that auto-generates end-to-end tests by intercepting your HTTP traffic. It runs as a transparent reverse proxy in front of your app, so it is **completely language-agnostic** — Node.js, Python, Go, Java, Ruby, anything that speaks HTTP. No SDK, no boilerplate, no hand-written assertions.

<p align="center">
  <img src=".github/assets/demo.gif" alt="Vantage record and replay demo" width="820" />
</p>

## Key Highlights

### 🎯 Zero code changes

Point your traffic at the Vantage proxy and your real API flows are captured as tests. Your application code stays untouched.

```bash
vantage record -c "npm run dev" --proxy 3000
```

### 📹 Record & replay real flows

Every request/response pair is saved as a deterministic YAML test set in `.vantage/`. Replay diffs HTTP status codes and JSON bodies to catch regressions before your users do.

### 🗄️ Ephemeral database provisioning

Stateful APIs mutate data, which makes tests flaky. Vantage integrates with **Testcontainers** to spin up isolated PostgreSQL/MongoDB instances before each run, inject the connection strings into your app, and tear everything down afterwards. Same slate, every run, no manual resets.

### 🎭 Smart response masking

Timestamps, JWTs, UUIDs and other volatile fields are automatically ignored when diffing, so dynamic data does not produce false failures. Add your own rules in config when you need to.

### 🚀 CI-native

`vantage test --ci` runs headless, enforces strict exit codes, and writes standard **JUnit XML** reports for GitHub Actions, GitLab CI, Jenkins, or CircleCI. `--watch` re-runs the suite on every file save during development.

### 📤 Eject to native code, no lock-in

Export any recorded suite to native `pytest` or `jest` files and own your tests outright.

```bash
vantage export --format pytest
vantage export --format jest --app-entry ./src/app.ts
```

<p align="center">
  <img src=".github/assets/architecture.svg" alt="How Vantage works: record and replay" width="900" />
</p>

## Quick Start

### 1. Install

```bash
npm install -g vantage-cli
```

### 2. Record traffic

Start your app behind the Vantage proxy. Vantage launches your server and intercepts traffic before forwarding it:

```bash
vantage record -c "npm run dev" --proxy 3000
```

Send requests (Postman, curl, your frontend) to **`http://localhost:6789`**. Every request/response pair is recorded as YAML inside `.vantage/`.

> Python, Go, or another stack? Same command, just swap the start command:
> `vantage record -c "python main.py" --proxy 5000`
>
> Working FastAPI example with committed fixtures and a pytest export: [examples/fastapi](examples/fastapi/) · Walkthrough: [Record your FastAPI app once, replay it as tests](https://dev.to/debkrm/record-your-fastapi-app-once-replay-it-as-tests-42ae)

### 3. Replay tests

```bash
vantage test -c "npm run dev"
```

Vantage provisions a fresh database, replays the recorded suite, and diffs status codes and JSON bodies. In CI:

```bash
vantage test --ci -c "node server.js"
```

### 4. Inspect and export

```bash
vantage list                                   # recorded test sets
vantage export --format pytest                 # eject to pytest
vantage export --format jest --out ./tests     # eject to jest
```

## Documentation

Full guides, CLI reference and examples: **https://vantagecli.vercel.app/docs**

- [CLI reference](docs/cli-reference.md) — all commands and flags
- [Troubleshooting](docs/troubleshooting.md) — port conflicts, Docker, missing test sets, replay secrets, proxies and redacted fixtures

## Configuration

Control redaction, noise masking, containers, and setup scripts in `.vantage/vantage.config.yaml`:

```yaml
noise:
  smart_masking: true
  body_fields:
    - user.lastLogin
  ignore_paths:
    - /_next/
    - .css

containers:
  - type: postgresql
    image: postgres:15-alpine
    env_var: DATABASE_URL

scripts:
  pre_test: "npx prisma db push"
```

## Recording safety

Recordings are redacted **by default before anything is saved**: authorization/API-key headers, credential cookie values (`session`, `sid`, `auth`, `token`, ...; ordinary cookies like `theme`/`locale` are preserved so replay state does not change), sensitive `Set-Cookie` values, known secret and payment body fields, `Bearer <token>` and `Basic <base64>` body values under any field name, and sensitive query parameters are replaced with `__VANTAGE_REDACTED__` in YAML fixtures, generated curl, reports, and Jest/pytest exports, in both proxy and SDK modes. Add project-specific fields (additive, defaults stay on):

```yaml
redaction:
  enabled: true        # set false only if you fully control where recordings go; the CLI warns loudly
  headers: [x-custom-auth]
  body_fields: [otp]
  query_params: [session_ref]
  cookies: [myapp_login]   # custom session-cookie names to redact
```

Sanitized fixtures are meant to be committed so CI and teammates can replay them. Ignore only generated output:

```gitignore
.vantage/reports/
.vantage/tmp/
```

Limits: redaction is heuristic. Cookie-name matching is name-based, so add custom session-cookie names via `redaction.cookies`. It covers known credential locations in structured JSON/form bodies, headers, cookies, query strings, and credential-like path segments (`/token/<value>`); it cannot reliably find secrets inside opaque free-text, XML, or binary payloads, so review recordings before committing.

### Replaying authenticated recordings in CI

Placeholders are restored at replay time from environment variables, in memory only — the fixture on disk never contains the secret. Map each placeholder path to an env var name in `.vantage/vantage.config.yaml`:

```yaml
replay:
  secrets:
    headers.authorization: VANTAGE_AUTH_TOKEN  # full header value, e.g. "Bearer ..."
    headers.cookie.session: VANTAGE_SESSION    # a single cookie component
    body.password: VANTAGE_PASSWORD            # nested paths work: body.user.token
    query.api_key: VANTAGE_API_KEY
```

```bash
VANTAGE_AUTH_TOKEN="Bearer $CI_TOKEN" vantage test --ci --target http://localhost:3000
```

If a mapped env var is missing, replay fails with `MISSING_REPLAY_SECRET` **before any request is sent**. Placeholders with no mapping are stripped, never sent literally. Limits: one env value per path, shared by every test case with a placeholder there; dynamic login flows (record a login, capture the issued token, reuse it later) are not supported — inject a token obtained outside Vantage.

### Old recordings

Recordings made before redaction existed may already contain raw secrets. Scan and migrate them:

```bash
vantage doctor --check-recordings          # reports file + field, never values; exits 1 if found or a fixture is malformed/unscanned
vantage doctor --check-recordings --fix    # rewrites fixtures with placeholders
```

A clean doctor scan is not proof a fixture contains no credentials — it checks known credential locations heuristically. Sanitizing does not un-leak a secret: **if a real credential was ever committed or shared, rotate it.**

## CLI Reference

| Command | What it does |
| --- | --- |
| `vantage record` | Start the recording proxy (`--port`, `--proxy`, `-c/--command`) |
| `vantage test` | Replay a test set (`--target`, `--test-set`, `--delay`, `--ci`, `--watch`) |
| `vantage list` | List recorded test sets |
| `vantage export` | Eject to native tests (`--format jest\|pytest`, `--out`, `--app-entry`) |
| `vantage doctor --check-recordings [--fix]` | Scan fixtures for raw secrets, optionally sanitize them |

Full flags and examples: **[docs/cli-reference.md](docs/cli-reference.md)** · **[Docs site](https://vantagecli.vercel.app/docs)**

## Why Vantage?

|  | Hand-written tests | Vantage |
| --- | --- | --- |
| Setup | SDKs, fixtures, boilerplate | One CLI command |
| Coverage | What you remembered to write | What your traffic actually does |
| Database state | Manual resets, shared dev DB | Fresh ephemeral DB per run |
| Dynamic fields | Flaky diffs, manual ignores | Smart masking built in |
| Lock-in | Framework-specific | Eject to jest/pytest anytime |

## Roadmap

- [ ] gRPC and WebSocket recording
- [ ] Coverage reporting from recorded flows
- [ ] Mock generation for downstream services
- [ ] Hosted test-set registry

## Contributing

Issues and pull requests are welcome. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) and [CONTRIBUTING.md](CONTRIBUTING.md) first. If Vantage is useful to you, consider starring the repository — it helps other developers discover the project.

## License

Open-source under the terms of the [MIT License](LICENSE).
