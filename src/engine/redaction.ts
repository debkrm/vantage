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
  /**
   * Extra cookie names whose values are redacted, in addition to the
   * sensitive-name defaults. Ordinary cookies (theme, locale, ...) are
   * preserved so replay does not silently change request state; add your
   * session cookie's name here if it is not a known sensitive name.
   */
  cookies?: string[];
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

/**
 * Body fields that hold a credential in some APIs and a plain setting in
 * others (`auth: "enabled"`, `authorization: "required"`), so they are
 * redacted only when the value looks like a credential or an opaque token.
 */
const AMBIGUOUS_BODY_FIELDS = new Set(['auth', 'authorization']);

/**
 * Cookie names treated as credentials. Cookie-name matching is heuristic:
 * a custom session cookie name (e.g. `myapp_login`) will not be caught
 * unless added via `redaction.cookies`. Ordinary preference cookies are
 * deliberately preserved — redacting every cookie silently changes the
 * request at replay and breaks regression tests for non-auth reasons.
 */
const DEFAULT_SENSITIVE_COOKIE_NAMES = new Set([
  'session', 'sid', 'sessionid', 'session_id', 'connect.sid', 'phpsessid',
  'jsessionid', 'asp.net_sessionid', 'auth', 'auth_token', 'access_token',
  'refresh_token', 'id_token', 'token', 'jwt', 'bearer', 'csrf', 'xsrf',
  'csrf_token', 'xsrf_token', '_csrf', 'remember', 'remember_me',
  'remember_token', 'api_key', 'secret', 'password', 'credential',
  'refresh', 'login', 'sso', 'oauth_token',
]);
const SENSITIVE_COOKIE_SEGMENTS = new Set([
  'session', 'sid', 'auth', 'token', 'secret', 'jwt', 'csrf', 'xsrf',
  'password', 'credential', 'refresh', 'login', 'sso',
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

/** `Basic` credentials are base64 of `user:password`; "Basic plan" is not. */
function isBasicCredential(encoded: string): boolean {
  return (
    /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) &&
    Buffer.from(encoded, 'base64').toString('latin1').includes(':')
  );
}

/**
 * True when the whole string is an HTTP credential, whatever field holds it:
 * `Bearer <token>` or `Basic <base64 of user:password>`. Text that only
 * mentions the scheme ("Bearer authentication", "use a Bearer token") is not.
 */
export function isCredentialValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(bearer|basic)\s+(\S+)$/i.exec(value.trim());
  if (!match) return false;
  const [, scheme, credential] = match;
  if (credential === REDACTED) return false;
  if (scheme.toLowerCase() === 'basic') return isBasicCredential(credential);
  // A short letters-only word is prose; anything else token-like is a secret.
  return (
    /^[A-Za-z0-9\-._~+/]{6,}=*$/.test(credential) &&
    !/^([a-z]{1,19}|[A-Z][a-z]{1,18})$/.test(credential)
  );
}

/** A long value without spaces that mixes in digits, e.g. a raw API token. */
function isOpaqueToken(value: unknown): boolean {
  return typeof value === 'string' && /^(?=.*\d)\S{16,}$/.test(value.trim());
}

/** Should this body entry be replaced, going by its name and its value? */
function isSecretBodyEntry(name: string, value: unknown, fields: Set<string>): boolean {
  const field = normalizeField(name);
  if (fields.has(field)) return true;
  if (isCredentialValue(value)) return true;
  return AMBIGUOUS_BODY_FIELDS.has(field) && value !== REDACTED && isOpaqueToken(value);
}

function bodyFieldSet(config?: RedactionConfig): Set<string> {
  return new Set([...BODY_FIELDS_NORMALIZED, ...normalizedSet(config?.body_fields || [])]);
}

export function isRedactionEnabled(config?: RedactionConfig): boolean {
  return config?.enabled !== false;
}

export function isSensitiveHeaderName(name: string, config?: RedactionConfig): boolean {
  const extra = new Set((config?.headers || []).map((h) => h.toLowerCase()));
  return isSensitiveHeader(name, extra);
}

export function isSensitiveBodyField(
  name: string,
  value: unknown,
  config?: RedactionConfig
): boolean {
  return isSecretBodyEntry(name, value, bodyFieldSet(config));
}

export function isSensitiveQueryParam(name: string, config?: RedactionConfig): boolean {
  return (
    QUERY_PARAMS_NORMALIZED.has(normalizeField(name)) ||
    normalizedSet(config?.query_params || []).has(normalizeField(name))
  );
}

export function isSensitiveCookieName(name: string, config?: RedactionConfig): boolean {
  const lower = name.trim().toLowerCase();
  if (DEFAULT_SENSITIVE_COOKIE_NAMES.has(lower)) return true;
  if ((config?.cookies || []).some((c) => c.trim().toLowerCase() === lower)) return true;
  // Segment match catches myapp_session / auth-token without flagging
  // names that merely contain the letters (author, tokenizer).
  return lower.split(/[^a-z0-9]+/).some((seg) => SENSITIVE_COOKIE_SEGMENTS.has(seg));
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

function redactCookieValue(
  value: string,
  isSetCookie: boolean,
  config?: RedactionConfig
): string {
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
          // Same sensitive-name policy for Cookie and Set-Cookie:
          // ordinary cookies keep their values, credential cookies don't.
          if (!isSensitiveCookieName(name, config)) return segment;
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
        ? value.map((v) => redactCookieValue(String(v), true, config))
        : redactCookieValue(String(value), true, config);
    } else if (lower === 'cookie') {
      out[name] = redactCookieValue(String(value), false, config);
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
      out[key] = isSecretBodyEntry(key, val, fields) ? REDACTED : sanitizeValue(val, fields);
    }
    return out;
  }
  return isCredentialValue(value) ? REDACTED : value;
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
 * a string that is itself a credential is replaced; anything else is
 * returned untouched.
 */
export function sanitizeBody(body: any, config?: RedactionConfig): any {
  if (body === null || body === undefined || !isRedactionEnabled(config)) return body;
  const fields = bodyFieldSet(config);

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
        if (isSecretBodyEntry(key, val, fields)) {
          rebuilt.append(key, REDACTED);
          changed = true;
        } else {
          rebuilt.append(key, val);
        }
      }
      return changed ? rebuilt.toString() : body;
    }
    return isCredentialValue(body) ? REDACTED : body;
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

const PATH_SECRET_KEYWORDS = new Set([
  'token', 'secret', 'apikey', 'api-key', 'access-token', 'refresh-token',
  'session', 'password', 'credential', 'reset-token', 'auth-token',
]);
const PATH_COMMON_SEGMENTS = new Set([
  'login', 'logout', 'callback', 'verify', 'confirm', 'refresh', 'new',
  'edit', 'create', 'delete', 'list',
]);
const JWT_SEGMENT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Indexes of path segments that look like embedded credentials: a long
 * segment following a keyword like /token/<value>, or a JWT-shaped segment.
 * Heuristic only — arbitrary opaque path secrets cannot be reliably found.
 */
export function sensitivePathSegments(pathname: string): number[] {
  const segments = pathname.split('/');
  const out: number[] = [];
  segments.forEach((segment, i) => {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* keep raw */ }
    if (JWT_SEGMENT.test(decoded)) { out.push(i); return; }
    const prev = (segments[i - 1] || '').toLowerCase();
    if (
      PATH_SECRET_KEYWORDS.has(prev) &&
      decoded.length >= 8 &&
      !PATH_COMMON_SEGMENTS.has(decoded.toLowerCase()) &&
      decoded !== REDACTED
    ) out.push(i);
  });
  return out;
}

/** Redact sensitive query parameters and credential-like path segments. */
export function sanitizePath(path: string, config?: RedactionConfig): string {
  if (!path || !isRedactionEnabled(config)) return path;
  const hashIdx0 = path.indexOf('#');
  const fragment0 = hashIdx0 === -1 ? '' : path.slice(hashIdx0);
  const noFrag = hashIdx0 === -1 ? path : path.slice(0, hashIdx0);
  const qIdx0 = noFrag.indexOf('?');
  const pathname = qIdx0 === -1 ? noFrag : noFrag.slice(0, qIdx0);
  const rest = qIdx0 === -1 ? '' : noFrag.slice(qIdx0);
  const secretIdx = sensitivePathSegments(pathname);
  if (secretIdx.length > 0) {
    const segments = pathname.split('/');
    for (const i of secretIdx) segments[i] = REDACTED;
    path = segments.join('/') + rest + fragment0;
  }
  if (!path.includes('?')) return path;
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

/** Names of the fields in a sanitized body whose value is the placeholder. */
export function redactedFieldNames(body: any): string[] {
  const names = new Set<string>();
  const walk = (value: any): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, val] of Object.entries(value)) {
      if (val === REDACTED && !Array.isArray(value)) names.add(key);
      else walk(val);
    }
  };
  walk(body);
  return [...names];
}

/** True when a sanitized body holds the placeholder as a value at any depth. */
export function hasRedactedValue(body: any): boolean {
  if (body === REDACTED) return true;
  return !!body && typeof body === 'object' && Object.values(body).some(hasRedactedValue);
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
