/**
 * Recording-time secret redaction.
 *
 * Redaction is separate from noise filtering: noise means "not useful for
 * deciding whether the app regressed", redaction means "must never be
 * persisted in its original form". Sanitization happens before anything is
 * written to disk (YAML fixtures, generated curl, reports, exports), in both
 * proxy and SDK recording modes, through this one shared module.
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
const CREDENTIAL_HEADER_PATTERN = /(auth|token|secret|api[-_]?key|password|credential)/i;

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
function redactCookieValue(value: string, isSetCookie: boolean): string {
  return value
    .split(isSetCookie ? /,(?=\s*[^;,=]+=)/ : ';')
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
    .join(isSetCookie ? ',' : ';');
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
    if (/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(trimmed)) {
      const params = new URLSearchParams(trimmed);
      let changed = false;
      for (const key of [...params.keys()]) {
        if (fields.has(normalizeField(key))) {
          params.set(key, REDACTED);
          changed = true;
        }
      }
      return changed ? params.toString() : body;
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
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(query)) {
    out[key] = params.has(normalizeField(key)) ? REDACTED : value;
  }
  return out;
}

/** Redact sensitive query parameters inside a recorded path/URL string. */
export function sanitizePath(path: string, config?: RedactionConfig): string {
  if (!path || !isRedactionEnabled(config) || !path.includes('?')) return path;
  const params = new Set([
    ...QUERY_PARAMS_NORMALIZED,
    ...normalizedSet(config?.query_params || []),
  ]);
  const [base, queryString] = path.split('?', 2);
  const search = new URLSearchParams(queryString);
  let changed = false;
  for (const key of [...search.keys()]) {
    if (params.has(normalizeField(key))) {
      search.set(key, REDACTED);
      changed = true;
    }
  }
  return changed ? `${base}?${search.toString()}` : path;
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
