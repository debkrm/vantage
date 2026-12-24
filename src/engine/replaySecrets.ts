/**
 * Replay-time secret resolution (PR 2 of #42).
 *
 * Contract, alongside redaction.ts:
 *   sanitizeForPersistence()  raw recording  -> sanitized fixture (placeholder)
 *   resolveForReplay()        sanitized fixture + env -> request with real
 *                             secrets restored in memory only, or a loud
 *                             failure before any HTTP request is made
 *   sanitizeForComparison()   live response  -> sanitized, then compared
 *
 * Secrets are restored only at runtime, from environment variables named in
 * config — never from the fixture itself:
 *
 *   replay:
 *     secrets:
 *       headers.authorization: VANTAGE_AUTH_TOKEN   # full header value
 *       headers.cookie.session: VANTAGE_SESSION     # one cookie component
 *       body.password: VANTAGE_PASSWORD             # nested: body.user.token
 *       query.api_key: VANTAGE_API_KEY
 *
 * Limits: one env value per configured path, shared by every test case that
 * has a placeholder there. Dynamic login flows (record a login, capture the
 * issued token, reuse it in later cases) are not supported; inject a token
 * obtained outside Vantage instead. Placeholders with no mapping are
 * stripped, never sent literally.
 */
import { REDACTED, RecordedPair, stripRedactedHeadersForReplay } from './redaction.js';

export interface ReplayConfig {
  /** Map of placeholder path -> environment variable name. */
  secrets?: Record<string, string>;
}

export class MissingReplaySecretError extends Error {
  readonly code = 'MISSING_REPLAY_SECRET';
  readonly missing: { path: string; envVar: string }[];
  constructor(missing: { path: string; envVar: string }[]) {
    super(
      'MISSING_REPLAY_SECRET: cannot replay, required secret environment ' +
        'variable(s) not set: ' +
        missing.map((m) => `${m.envVar} (for ${m.path})`).join(', ') +
        '. No request was sent.'
    );
    this.name = 'MissingReplaySecretError';
    this.missing = missing;
  }
}

type Request = RecordedPair['request'];

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/** Case-insensitive header lookup; returns the actual key present. */
function headerKey(headers: Record<string, any>, name: string): string | undefined {
  return Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
}

/** Does the placeholder live at this configured path in this request? */
function placeholderAt(request: Request, segments: string[]): boolean {
  const [root, ...rest] = segments;
  if (root === 'headers') {
    if (rest[0]?.toLowerCase() === 'cookie' && rest.length > 1) {
      const key = headerKey(request.headers || {}, 'cookie');
      if (!key) return false;
      const cookieName = rest.slice(1).join('.');
      return String(request.headers[key])
        .split(';')
        .some((seg) => {
          const eq = seg.indexOf('=');
          return (
            eq !== -1 &&
            seg.slice(0, eq).trim() === cookieName &&
            seg.slice(eq + 1).trim() === REDACTED
          );
        });
    }
    const key = headerKey(request.headers || {}, rest.join('.'));
    return !!key && String(request.headers[key]).includes(REDACTED);
  }
  if (root === 'body' || root === 'query') {
    let node: any = root === 'body' ? request.body : request.query;
    // JSON-string bodies: placeholders live inside the parsed structure.
    if (root === 'body' && typeof node === 'string') {
      try { node = JSON.parse(node); } catch { return node.includes(REDACTED); }
    }
    for (const seg of rest) {
      if (node === null || typeof node !== 'object') return false;
      node = node[seg];
    }
    return node === REDACTED || (typeof node === 'string' && node.includes(REDACTED));
  }
  return false;
}

function applySecret(request: Request, segments: string[], value: string): void {
  const [root, ...rest] = segments;
  if (root === 'headers') {
    if (rest[0]?.toLowerCase() === 'cookie' && rest.length > 1) {
      const key = headerKey(request.headers, 'cookie');
      if (!key) return;
      const cookieName = rest.slice(1).join('.');
      request.headers[key] = String(request.headers[key])
        .split(';')
        .map((seg) => {
          const eq = seg.indexOf('=');
          if (eq === -1 || seg.slice(0, eq).trim() !== cookieName) return seg.trim();
          return `${cookieName}=${value}`;
        })
        .join('; ');
      return;
    }
    const key = headerKey(request.headers, rest.join('.'));
    if (key) {
      const current = String(request.headers[key]);
      request.headers[key] =
        current === REDACTED ? value : current.split(REDACTED).join(value);
    }
    return;
  }
  if (root === 'body' || root === 'query') {
    let container: any = root === 'body' ? request.body : request.query;
    let wasJsonString = false;
    if (root === 'body' && typeof container === 'string') {
      try { container = JSON.parse(container); wasJsonString = true; } catch { return; }
    }
    let node = container;
    for (const seg of rest.slice(0, -1)) {
      if (node === null || typeof node !== 'object') return;
      node = node[seg];
    }
    const last = rest[rest.length - 1];
    if (node && typeof node === 'object' && last in node) {
      node[last] =
        typeof node[last] === 'string' && node[last] !== REDACTED
          ? node[last].split(REDACTED).join(value)
          : value;
    }
    if (wasJsonString) request.body = JSON.stringify(container);
    // Keep the recorded path's query string in sync for query secrets.
    if (root === 'query' && rest.length === 1 && request.path.includes('?')) {
      const [base, qs] = request.path.split('?', 2);
      const params = new URLSearchParams(qs);
      if (params.get(rest[0]) === REDACTED) {
        params.set(rest[0], value);
        request.path = `${base}?${params.toString()}`;
      }
    }
  }
}

/** Remove any placeholder that has no env mapping, wherever it sits. */
function stripUnmappedPlaceholders(request: Request): void {
  request.headers = stripRedactedHeadersForReplay(request.headers);
  const stripValue = (node: any): any => {
    if (Array.isArray(node)) return node.map(stripValue);
    if (node && typeof node === 'object') {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(node)) {
        if (v === REDACTED) continue;
        out[k] = stripValue(v);
      }
      return out;
    }
    return node;
  };
  if (typeof request.body === 'string') {
    try {
      const parsed = JSON.parse(request.body);
      if (parsed && typeof parsed === 'object') {
        request.body = JSON.stringify(stripValue(parsed));
      } else if (request.body.includes(REDACTED)) {
        // Form-encoded or opaque: drop placeholder pairs, never send literal.
        request.body = request.body
          .split('&')
          .filter((pair: string) => !pair.includes(REDACTED))
          .join('&');
      }
    } catch {
      if (request.body.includes(REDACTED)) {
        request.body = request.body
          .split('&')
          .filter((pair: string) => !pair.includes(REDACTED))
          .join('&');
      }
    }
  } else if (request.body && typeof request.body === 'object') {
    request.body = stripValue(request.body);
  }
  if (request.query && typeof request.query === 'object') {
    request.query = stripValue(request.query);
  }
  if (request.path.includes(REDACTED)) {
    const [base, qs = ''] = request.path.split('?', 2);
    const params = new URLSearchParams(qs);
    const kept = new URLSearchParams();
    for (const [k, v] of params.entries()) {
      if (v !== REDACTED) kept.append(k, v);
    }
    const rebuilt = kept.toString();
    request.path = rebuilt ? `${base}?${rebuilt}` : base;
  }
}

function parsePath(path: string): string[] {
  const segments = path.split('.').filter(Boolean);
  if (segments[0] === 'request') segments.shift();
  return segments;
}

/**
 * Check every mapped placeholder across all cases up front, so a missing
 * secret fails the run before the first HTTP request, not midway through.
 */
export function validateReplaySecrets(
  testCases: { request: Request }[],
  config?: ReplayConfig,
  env: Record<string, string | undefined> = process.env
): void {
  const missing: { path: string; envVar: string }[] = [];
  for (const [path, envVar] of Object.entries(config?.secrets || {})) {
    const needed = testCases.some((tc) => placeholderAt(tc.request, parsePath(path)));
    if (needed && !env[envVar]) missing.push({ path, envVar });
  }
  if (missing.length > 0) throw new MissingReplaySecretError(missing);
}

/**
 * Resolve a recorded request for replay: restore mapped placeholders from
 * the environment (in memory only), strip unmapped ones, and throw
 * MissingReplaySecretError before any request if a mapped env var is unset.
 */
export function resolveForReplay(
  recorded: Request,
  config?: ReplayConfig,
  env: Record<string, string | undefined> = process.env
): Request {
  const request = clone(recorded);
  request.headers = request.headers || {};
  request.query = request.query || {};
  const missing: { path: string; envVar: string }[] = [];
  for (const [path, envVar] of Object.entries(config?.secrets || {})) {
    const segments = parsePath(path);
    if (!placeholderAt(request, segments)) continue;
    const value = env[envVar];
    if (!value) {
      missing.push({ path, envVar });
    } else {
      applySecret(request, segments, value);
    }
  }
  if (missing.length > 0) throw new MissingReplaySecretError(missing);
  stripUnmappedPlaceholders(request);
  return request;
}
