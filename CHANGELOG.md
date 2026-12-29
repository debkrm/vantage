# Changelog

All notable changes to vantage-cli are documented here. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- CLI interface polish: clearer record/replay state banners, captured-request
  count, keyboard hints, and explicit replay states (running / passed /
  failed / unable to run) with a color-coded summary. No behavior change.

### Fixed

- The CLI banner and recorded fixture metadata now use the installed package
  version instead of stale hardcoded values.

## [1.2.0] - 2026-12-28

### Added

- FastAPI sample in `examples/fastapi/` proving language-agnostic
  record/replay/export with committed sanitized fixtures.
- Troubleshooting guide in `docs/troubleshooting.md` (port conflicts,
  Docker, empty test sets, missing replay secrets, proxy environment,
  redacted fixtures), linked from the README and CLI reference (#56).
- FastAPI tutorial linked from the README Quick Start.
- `.vantage/vantage.config.yaml` is checked when it is loaded: an unknown key, a
  wrong type or a missing `type` or `env_var` of a container stops the command
  with exit code 1 and a message that names each key (#53).
- Smart masking covers epoch timestamps, in seconds or milliseconds, in fields
  with a timestamp-like name such as `created_at` or `updatedAt`, in replay and
  in exported tests (#23).

### Fixed

- Exported Jest and pytest tests now pass when the recorded response
  contains redacted values: the live response is masked where the recording
  holds `__VANTAGE_REDACTED__`, while the field must still be present (#48).
- Body values shaped like a credential (`Bearer <token>`, `Basic <base64>`)
  are redacted under any field name, and so is a raw token under `auth` or
  `authorization`. `vantage doctor --check-recordings [--fix]` covers both.
  Ordinary values such as `auth: "enabled"` are kept (#46).
- `record` and `test` stop with exit code 1 and a message with the command when
  the app started by `-c` exits with an error before it is ready, or, in
  `test`, does not answer at the target after `--delay` (#54).
- `vantage test --ci` exits with 1, not with "All Tests Passed", when the run
  ends before the first test, for example because `scripts.pre_test` failed.
- `vantage test --ci` prints the reason and exits with 1 when there is nothing
  to replay: the newest test set is empty, there is none, or `--test-set` names
  one that does not exist. A missing replay secret is named too (#59).
- `vantage record` listens on `record_port` of the config when `--port` is not
  given, and the Express middleware sends to the port in use, not always to
  6789. `record -c` passes it to the app as `VANTAGE_RECORD_PORT` (#62).

## [1.1.0] - 2026-12-24

Recording safety by default. Recorded API tests should not preserve raw
credentials — this release makes sanitized fixtures the default and safe to
commit and replay in CI. Tracking issue: #42.

### Added

- **Redaction by default before persistence.** Authorization/API-key
  headers, credential cookie values (`session`, `sid`, `auth`, `token`, …),
  sensitive `Set-Cookie` values, known secret and payment/identity body
  fields, sensitive query parameters, and credential-like path segments
  (`/token/<value>`) are replaced with `__VANTAGE_REDACTED__` in YAML
  fixtures, generated curl, reports, and Jest/pytest exports. The proxy and
  the Express SDK share one central sanitizer; the SDK sanitizes in the app
  process before sending. Ordinary cookies such as `theme`/`locale` are
  preserved so replay state does not change.
- **`redaction` config section** (separate from `noise`): enabled by
  default, explicit opt-out with a loud CLI warning, and additive
  `headers` / `body_fields` / `query_params` / `cookies` lists for
  project-specific fields. Custom rules also apply when exporting legacy
  recordings to Jest/pytest.
- **Authenticated replay via `replay.secrets`.** Placeholders are restored
  at replay time from environment variables mapped by path
  (`headers.authorization`, `headers.cookie.session`, `body.user.token`,
  `query.api_key`), in memory only — the fixture on disk never contains the
  secret. A missing or whitespace-only variable fails replay with
  `MISSING_REPLAY_SECRET` before any request is sent (and before the app or
  pre-test script starts); unmapped placeholders are stripped, never sent
  literally, including inside compound `Cookie` headers.
- **`vantage doctor --check-recordings [--fix]`** for recordings made
  before redaction existed: scans fixtures for raw secrets (reports file +
  field, never values; malformed fixtures are reported as unscanned and
  left untouched), and `--fix` rewrites them with placeholders.
- Sanitized `.vantage/` fixtures are meant to be committed; ignore only
  `.vantage/reports/` and `.vantage/tmp/`.
- `SECURITY.md` with supported versions and private reporting guidance.

### Fixed

- JUnit report XML now escapes `testId` in testcase names (`&`, `<`, `>`,
  quotes), so test ids containing XML-special characters no longer produce
  malformed reports. (#21)

### Upgrade guidance

```bash
npm install -g vantage-cli@1.1.0
vantage doctor --check-recordings
```

- Authenticated recordings now need `replay.secrets` environment mappings
  in `.vantage/vantage.config.yaml` (see README, "Replaying authenticated
  recordings in CI").
- **If credentials were previously committed or shared, rotate them.**
  Updating Vantage or sanitizing a fixture does not remove secrets from Git
  history.

### Known limitations

- Redaction and the doctor scan are heuristic: cookie-name and
  path-segment detection are name-based (configure custom names), and
  secrets inside opaque free-text, XML, or binary payloads cannot be
  reliably found. Review recordings before committing.
- One environment value per `replay.secrets` path, shared by every test
  case with a placeholder there. Dynamic login flows (record a login,
  capture the issued token, reuse it later) are not supported — inject a
  token obtained outside Vantage.

## [1.0.3] - 2026-12-23

First release with external contributions. Thanks to @Jiayze, @MikeiasYuri,
@Aarpit688, @shahlal07, @mourya-2007, and @ggscavazza.

### Added

- `vantage --version` / `-v` flag. (#19 by @Jiayze, closes #12)
- Node >= 22 required.

### Fixed

- Recorded YAML `metadata.app_port` and the saved curl line now use the
  real `--proxy` port instead of the config default. (#38 by @Aarpit688,
  closes #4)
- `vantage test --ci` no longer crashes with ENOENT on the first run: the
  JUnit report directory is created before the XML is written. (#8 by
  @MikeiasYuri, closes #1)
- Jest and pytest exports apply smart masking and noise rules, emitting
  dynamic matchers for timestamps, UUIDs, and JWTs instead of baking raw
  values into assertions. (#9 by @MikeiasYuri, closes #2)
- Jest export resolves `--app-entry` correctly from nested output
  directories. (#7 by @Jiayze, closes #3)
- `noise.ignore_paths` from config is no longer dropped by `loadConfig()`.
  (#26 by @shahlal07, closes #20)
- Express SDK recordings are sent in order, so stateful flows replay
  chronologically.

### Under the hood

- GitHub Actions CI: build + tests on Node 22/24, sample-app record/replay
  e2e, and real testcontainers (Postgres + Mongo) including a DB-backed
  record/replay loop.
- Issue/PR templates, CODE_OF_CONDUCT, CONTRIBUTING guide.

[1.2.0]: https://github.com/debkrm/vantage/releases/tag/v1.2.0
[1.1.0]: https://github.com/debkrm/vantage/releases/tag/v1.1.0
[1.0.3]: https://github.com/debkrm/vantage/releases/tag/v1.0.3
