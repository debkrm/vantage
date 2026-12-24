# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.1.x | ✅ |
| < 1.1 | ❌ — please upgrade; versions before 1.1.0 record raw credentials (see below) |

Security fixes land on the latest 1.1.x release. There are no backports to
older versions.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub Security Advisories:
open the repository's **Security** tab and choose **Report a vulnerability**.
Do not open a public issue for a suspected vulnerability, and do not include
real credentials or recorded traffic containing secrets in a report — a
minimal reproduction with fake values is enough.

> Maintainer note: private vulnerability reporting must be enabled in
> repository Settings → Security before the "Report a vulnerability" button
> appears. Until then, please open a minimal public issue asking for a
> private channel, without disclosing details.

What to expect:

- Acknowledgement within 7 days.
- A fix or a mitigation plan for confirmed issues, shipped in a patch release
  with credit to the reporter (unless you prefer to stay anonymous).
- Coordinated disclosure: please give us a reasonable window to release a
  fix before publishing details.

## Recording safety: scope and limitations

Vantage records real HTTP traffic, so what it persists matters. Since
1.1.0, recordings are redacted **by default before anything is saved**:
authorization/API-key headers, credential cookie values, sensitive
`Set-Cookie` values, known secret and payment body fields, `Bearer <token>`
and `Basic <base64>` body values under any field name, sensitive query
parameters, and credential-like path segments are replaced with
`__VANTAGE_REDACTED__` in YAML fixtures, generated curl, reports, and
Jest/pytest exports, in both proxy and Express SDK modes. Secrets are
restored at replay time only, from environment variables configured via
`replay.secrets`; a missing variable fails replay before any request is
sent, and unmapped placeholders are stripped, never sent literally.

This is a heuristic, not a guarantee:

- Cookie-name and path-segment detection are name-based. Add custom
  session-cookie names via `redaction.cookies` and project-specific fields
  via `redaction.headers` / `redaction.body_fields` / `redaction.query_params`.
- Structured JSON/form bodies, headers, cookies, and query strings are
  covered. Secrets inside opaque free-text, XML, or binary payloads cannot
  be reliably found. Review recordings before committing them.
- `vantage doctor --check-recordings` scans older fixtures for known
  credential locations, but a clean scan is not proof a fixture contains no
  credentials.
- Setting `redaction.enabled: false` turns all of this off. The CLI warns
  loudly; only do it if you fully control where recordings go.

## If a credential was ever recorded or committed

Sanitizing a fixture does not un-leak a secret, and it does not clean Git
history. If a real credential was ever committed, shared, or published:

1. **Rotate it immediately** — treat it as compromised.
2. Run `vantage doctor --check-recordings --fix` to sanitize fixtures.
3. Purge the secret from Git history if the repository was shared, and
   check forks, CI artifacts, and caches.

Recordings made with versions before 1.1.0 may contain raw secrets. Scan
them with `vantage doctor --check-recordings` after upgrading, and rotate
anything it finds that was ever shared.
