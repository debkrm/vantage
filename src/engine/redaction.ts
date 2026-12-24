/**
 * Recording-time secret redaction.
 *
 * Redaction is separate from noise filtering: noise means "not useful for
 * deciding whether the app regressed", redaction means "must never be
 * persisted in its original form". Sanitization happens before anything is
 * written to disk (YAML fixtures, generated curl, reports, exports), in both
 * proxy and SDK recording modes, through this one shared module.
 *
 * Limits: this is heuristic redaction of known credential locations
 * (headers, cookies, structured JSON/form body fields, query params).
 * It cannot guarantee discovery of secrets inside opaque free-text, XML,
 * or binary payloads; review recordings before committing them. Extra
 * body fields can be configured via `redaction.body_fields`.
 */

export const REDACTED = '__VANTAGE_REDACTED__';

export interface RedactionConfig {
  /** Default true. Set false only if you fully control where recordings go. */
  enabled?: boolean;
  /** Extra header names to redact, in addition to the defaults. */
  headers?: string[];
  /** Extra body field names to redact, in addition to the defaults. */
  body_fields?: string[];
  /** Extra query parameter names to redact, in addition to the defaults. */
  query_params?: string[];
}

const DEFAULT_REDACTED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-amz-security-token',
]);

/**
 * Conservative pattern for custom credential header names, so something like
 * X-Internal-Access-Token does not escape just because the name is unfamiliar.
 */
// Segment-delimited so operational headers like X-Authentication-Mode are
// kept, while X-Internal-Access-Token is still caught.
const CREDENTIAL_HEADER_PATTERN =
  /(^|[-_])(auth|token|secret|api[-_]?key|password|credential)([-_]|$)/i;

const DEFAULT_REDACTED_BODY_FIELDS = new Set([
  'password',
  'passwd',
  'secret',
  'client_secret',
  'access_token',
  'refresh_token',
  'id_token',
  'api_key',
  'token',
  'private_key',
  'credential',
  'session_id',
  'session_token',
  // Trade-off: `session`/`jwt`/`bearer` can be ordinary business fields in
  // some apps, but in recorded traffic they overwhelmingly carry credentials,
  // so they are redacted by default; opt out per-project if that breaks tests.
  'session',
  'jwt',
  'bearer',
  'access_key',
  'access_key_id',
  'secret_access_key',
  'secret_key',
  'card_number',
  'cvv',
  'cvc',
  'iban',
  'bank_account',
  'ssn',
  'national_id',
]);

const DEFAULT_REDACTED_QUERY_PARAMS = new Set([
  'access_token',
  'refresh_token',
  'api_key',
  'client_secret',
  'password',
  'secret',
  'signature',
  'code',
]);

/** Normalize a field name so accessToken, access-token and access_token match. */
function normalizeField(name: string): string {
  return name.toLowerCase().replace(/[-_]/g, '');
}

function normalizedSet(names: Iterable<string>): Set<string> {
  return new Set([...names].map(normalizeField));
}

const BODY_FIELDS_NORMALIZED = normalizedSet(DEFAULT_REDACTED_BODY_FIELDS);
const QUERY_PARAMS_NORMALIZED = normalizedSet(DEFAULT_REDACTED_QUERY_PARAMS);

export function isRedactionEnabled(config?: RedactionConfig): boolean {
  return config?.enabled !== false;
}

export function isSensitiveHeaderName(name: string, config?: RedactionConfig): boolean {
  const extra = new Set((config?.headers || []).map((h) => h.toLowerCase()));
  return isSensitiveHeader(name, extra);
}

export function isSensitiveBodyField(name: string, config?: RedactionConfig): boolean {
  return (
    BODY_FIELDS_NORMALIZED.has(normalizeField(name)) ||
    normalizedSet(config?.body_fields || []).has(normalizeField(name))
  );
}

export function isSensitiveQueryParam(name: string, config?: RedactionConfig): boolean {
  return (
    QUERY_PARAMS_NORMALIZED.has(normalizeField(name)) ||
    normalizedSet(config?.query_params || []).has(normalizeField(name))
  );
}

function isSensitiveHeader(name: string, extra: Set<string>): boolean {
  const lower = name.toLowerCase();
  return (
    DEFAULT_REDACTED_HEADERS.has(lower) ||
    extra.has(lower) ||
    CREDENTIAL_HEADER_PATTERN.test(name)
  );
}

/**
 * Redact cookie values while preserving cookie names and attributes, so replay
 * can still verify presence and security attributes (HttpOnly, Secure, ...).
 * Handles both Cookie request headers and Set-Cookie response headers.
 */
/**
 * Split a combined Set-Cookie string into individual cookies. A comma only
 * separates cookies when what follows looks like `name=` before the next
 * `;` — this keeps Expires dates ("Expires=Wed, 21 Oct 2026 ... GMT")
 * intact, since the date fragment contains no `=`.
 */
export function splitSetCookieString(value: string): string[] {
  const cookies: string[] = [];
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== ',') continue;
    const rest = value.slice(i + 1);
    const semi = rest.indexOf(';');
    const head = (semi === -1 ? rest : rest.slice(0, semi)).trim();
    // Next cookie must start with a valid cookie name followed by '='.
    if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\s*=/.test(head)) {
      cookies.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  cookies.push(value.slice(start).trim());
  return cookies.filter(Boolean);
}

function redactCookieValue(value: string, isSetCookie: boolean): string {
  const parts = isSetCookie ? splitSetCookieString(value) : [value];
  return parts
    .map((part) => {
      const segments = part.split(';');
      return segments
        .map((segment, index) => {
          const eq = segment.indexOf('=');
          if (eq === -1) return segment;
          const name = segment.slice(0, eq);
          // For Set-Cookie only the first name=value is the cookie itself;
          // later segments are attributes (Path=/, SameSite=Lax, ...).
          if (isSetCookie && index > 0) return segment;
          return `${name}=${REDACTED}`;
        })
        .join(';');
    })
    .join(isSetCookie ? ', ' : ';');
}

export function sanitizeHeaders(
  headers: Record<string, any> | undefined,
  config?: RedactionConfig
): Record<string, any> {
  if (!headers || !isRedactionEnabled(config)) return headers || {};
  const extra = new Set((config?.headers || []).map((h) => h.toLowerCase()));
  const out: Record<string, any> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (lower === 'set-cookie') {
      out[name] = Array.isArray(value)
        ? value.map((v) => redactCookieValue(String(v), true))
        : redactCookieValue(String(value), true);
    } else if (lower === 'cookie') {
      out[name] = redactCookieValue(String(value), false);
    } else if (isSensitiveHeader(name, extra)) {
      out[name] = REDACTED;
    } else {
      out[name] = value;
    }
  }
  return out;
}

function sanitizeValue(value: any, fields: Set<string>): any {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, fields));
  }
  if (value && typeof value === 'object') {
    if (Buffer.isBuffer(value)) return value;
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = fields.has(normalizeField(key)) ? REDACTED : sanitizeValue(val, fields);
    }
    return out;
  }
  return value;
}

/** True for `a=1&b=&c[]=2` style bodies (every segment is key=value). */
function isFormEncoded(trimmed: string): boolean {
  if (!trimmed || /[\s<>]/.test(trimmed)) return false;
  return trimmed.split('&').every((part) => {
    const eq = part.indexOf('=');
    return eq > 0;
  });
}

/**
 * True when a body is opaque to the sanitizer: a non-empty string that is
 * neither parseable JSON nor form-encoded (free text, XML, ...). Secrets in
 * such payloads cannot be reliably discovered; callers should warn.
 */
export function isOpaqueBody(body: any): boolean {
  if (typeof body !== 'string' || !body.trim()) return false;
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return false;
    } catch {
      return true;
    }
  }
  return !isFormEncoded(trimmed);
}

export function hasOpaqueBody(pair: RecordedPair): boolean {
  return isOpaqueBody(pair.request?.body) || isOpaqueBody(pair.response?.body);
}

export const REDACTION_DISABLED_WARNING =
  'WARNING: Recording redaction is disabled (redaction.enabled: false). ' +
  'Recorded requests and responses may contain credentials.';

export function warnIfRedactionDisabled(
  config?: RedactionConfig,
  log: (msg: string) => void = console.warn
): boolean {
  if (isRedactionEnabled(config)) return false;
  log(REDACTION_DISABLED_WARNING);
  return true;
}

/**
 * Sanitize a request/response body. Objects and arrays are walked recursively;
 * JSON and form-encoded strings are parsed, sanitized and re-serialized;
 * anything else is returned untouched.
 */
export function sanitizeBody(body: any, config?: RedactionConfig): any {
  if (body === null || body === undefined || !isRedactionEnabled(config)) return body;
  const fields = new Set([
    ...BODY_FIELDS_NORMALIZED,
    ...normalizedSet(config?.body_fields || []),
  ]);

  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(sanitizeValue(JSON.parse(trimmed), fields));
      } catch {
        return body;
      }
    }
    if (isFormEncoded(trimmed)) {
      const params = new URLSearchParams(trimmed);
      let changed = false;
      const rebuilt = new URLSearchParams();
      for (const [key, val] of params.entries()) {
        if (fields.has(normalizeField(key))) {
          rebuilt.append(key, REDACTED);
          changed = true;
        } else {
          rebuilt.append(key, val);
        }
      }
      return changed ? rebuilt.toString() : body;
    }
    return body;
  }

  return sanitizeValue(body, fields);
}

export function sanitizeQuery(
  query: Record<string, any> | undefined,
  config?: RedactionConfig
): Record<string, any> {
  if (!query || !isRedactionEnabled(config)) return query || {};
  const params = new Set([
    ...QUERY_PARAMS_NORMALIZED,
    ...normalizedSet(config?.query_params || []),
  ]);
  const walk = (value: any): any => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = params.has(normalizeField(k)) ? REDACTED : walk(v);
      }
      return out;
    }
    return value;
  };
  return walk(query);
}

/** Redact sensitive query parameters inside a recorded path/URL string. */
export function sanitizePath(path: string, config?: RedactionConfig): string {
  if (!path || !isRedactionEnabled(config) || !path.includes('?')) return path;
  const params = new Set([
    ...QUERY_PARAMS_NORMALIZED,
    ...normalizedSet(config?.query_params || []),
  ]);
  const hashIdx = path.indexOf('#');
  const fragment = hashIdx === -1 ? '' : path.slice(hashIdx);
  const withoutFragment = hashIdx === -1 ? path : path.slice(0, hashIdx);
  const qIdx = withoutFragment.indexOf('?');
  const base = withoutFragment.slice(0, qIdx);
  const queryString = withoutFragment.slice(qIdx + 1);
  const search = new URLSearchParams(queryString);
  let changed = false;
  const rebuilt = new URLSearchParams();
  for (const [key, val] of search.entries()) {
    if (params.has(normalizeField(key))) {
      rebuilt.append(key, REDACTED);
      changed = true;
    } else {
      rebuilt.append(key, val);
    }
  }
  return changed ? `${base}?${rebuilt.toString()}${fragment}` : path;
}

/**
 * Prepare recorded request headers for replay: the placeholder must never
 * be sent literally, including inside compound Cookie values. Redacted
 * cookie components are stripped (the whole header drops if all are
 * redacted); any other header containing the placeholder is omitted.
 * Env-var secret injection that restores real values is PR 2 of #42.
 */
export function stripRedactedHeadersForReplay(
  headers: Record<string, any> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(headers || {})) {
    const value = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue);
    if (key.toLowerCase() === 'cookie') {
      const kept = value
        .split(';')
        .map((seg) => seg.trim())
        .filter((seg) => {
          const eq = seg.indexOf('=');
          return eq !== -1 && seg.slice(eq + 1).trim() !== REDACTED;
        });
      if (kept.length > 0) out[key] = kept.join('; ');
    } else if (!value.includes(REDACTED)) {
      out[key] = value;
    }
  }
  return out;
}

export interface RecordedPair {
  request: {
    method: string;
    path: string;
    headers: Record<string, any>;
    body: any;
    query: Record<string, any>;
  };
  response: {
    status: number;
    headers: Record<string, any>;
    body: any;
  };
}

/**
 * The single sanitization boundary for a recorded request/response pair.
 * Both proxy mode and SDK mode pass through here before persistence.
 */
export function sanitizeTestCase<T extends RecordedPair>(testCase: T, config?: RedactionConfig): T {
  if (!isRedactionEnabled(config)) return testCase;
  return {
    ...testCase,
    request: {
      ...testCase.request,
      path: sanitizePath(testCase.request.path, config),
      headers: sanitizeHeaders(testCase.request.headers, config),
      query: sanitizeQuery(testCase.request.query, config),
      body: sanitizeBody(testCase.request.body, config),
    },
    response: {
      ...testCase.response,
      headers: sanitizeHeaders(testCase.response.headers, config),
      body: sanitizeBody(testCase.response.body, config),
    },
  };
}

/**
 * Sanitize an actual replay response the same way the recorded one was
 * sanitized, so a fresh token in the live response does not diff against the
 * recorded placeholder on every run.
 */
export function sanitizeResponseForComparison(
  headers: Record<string, any> | undefined,
  body: any,
  config?: RedactionConfig
): { headers: Record<string, any>; body: any } {
  return {
    headers: sanitizeHeaders(headers, config),
    body: sanitizeBody(body, config),
  };
}

/** Contract alias: raw recording -> sanitized fixture. See replaySecrets.ts. */
export const sanitizeForPersistence = sanitizeTestCase;
/** Contract alias: live response -> sanitized for comparison. */
export const sanitizeForComparison = sanitizeResponseForComparison;
