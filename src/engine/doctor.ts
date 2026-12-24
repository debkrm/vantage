/**
 * Legacy recording scan / migration (`vantage doctor --check-recordings`).
 *
 * Recordings made before redaction existed (or with redaction disabled) may
 * contain raw credentials. This scans .vantage fixtures for values sitting
 * in known credential locations and reports file + field only — secret
 * values are never printed. `--fix` rewrites fixtures through the same
 * sanitizer used at recording time.
 *
 * Sanitizing a fixture does not un-leak a secret: if a real credential was
 * ever committed or shared, rotate it.
 */
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import {
  REDACTED,
  RedactionConfig,
  isCredentialValue,
  isSensitiveBodyField,
  isSensitiveCookieName,
  isSensitiveHeaderName,
  isSensitiveQueryParam,
  sanitizeTestCase,
  sensitivePathSegments,
  splitSetCookieString,
} from './redaction.js';
import { buildCurl } from './storage.js';

export interface RecordingFinding {
  file: string;
  field: string;
  kind: 'header' | 'cookie' | 'body' | 'query' | 'path' | 'curl' | 'unscanned';
}

function isRawSecret(value: any): boolean {
  return typeof value === 'string' && value.length > 0 && value !== REDACTED;
}

function scanHeaders(
  headers: Record<string, any> | undefined,
  prefix: string,
  file: string,
  config: RedactionConfig | undefined,
  findings: RecordingFinding[]
): void {
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    if (lower === 'cookie') {
      for (const seg of String(value).split(';')) {
        const eq = seg.indexOf('=');
        const cookieName = eq === -1 ? '' : seg.slice(0, eq).trim();
        if (eq !== -1 && isSensitiveCookieName(cookieName, config) && isRawSecret(seg.slice(eq + 1).trim())) {
          findings.push({ file, field: `${prefix}.cookie.${cookieName}`, kind: 'cookie' });
        }
      }
    } else if (lower === 'set-cookie') {
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        for (const cookie of splitSetCookieString(String(v))) {
          const first = cookie.split(';')[0];
          const eq = first.indexOf('=');
          const cookieName = eq === -1 ? '' : first.slice(0, eq).trim();
          if (eq !== -1 && isSensitiveCookieName(cookieName, config) && isRawSecret(first.slice(eq + 1).trim())) {
            findings.push({ file, field: `${prefix}.set-cookie.${cookieName}`, kind: 'cookie' });
          }
        }
      }
    } else if (isSensitiveHeaderName(name, config) && isRawSecret(String(value))) {
      findings.push({ file, field: `${prefix}.${lower}`, kind: 'header' });
    }
  }
}

function scanBody(
  body: any,
  prefix: string,
  file: string,
  config: RedactionConfig | undefined,
  findings: RecordingFinding[]
): void {
  if (typeof body === 'string') {
    if (isCredentialValue(body)) {
      findings.push({ file, field: prefix, kind: 'body' });
      return;
    }
    const trimmed = body.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        scanBody(JSON.parse(trimmed), prefix, file, config, findings);
        return;
      } catch { /* opaque: cannot scan reliably, documented limit */ }
    }
    if (trimmed && !/[\s<>]/.test(trimmed) && trimmed.includes('=')) {
      for (const [key, val] of new URLSearchParams(trimmed).entries()) {
        if (isSensitiveBodyField(key, val, config) && isRawSecret(val)) {
          findings.push({ file, field: `${prefix}.${key}`, kind: 'body' });
        }
      }
    }
    return;
  }
  if (Array.isArray(body)) {
    body.forEach((item, i) => scanBody(item, `${prefix}.${i}`, file, config, findings));
    return;
  }
  if (body && typeof body === 'object') {
    for (const [key, val] of Object.entries(body)) {
      if (isSensitiveBodyField(key, val, config) && isRawSecret(val as any)) {
        findings.push({ file, field: `${prefix}.${key}`, kind: 'body' });
      } else {
        scanBody(val, `${prefix}.${key}`, file, config, findings);
      }
    }
  }
}

function scanQuery(
  query: Record<string, any> | undefined,
  prefix: string,
  file: string,
  config: RedactionConfig | undefined,
  findings: RecordingFinding[]
): void {
  for (const [key, val] of Object.entries(query || {})) {
    if (isSensitiveQueryParam(key, config) && isRawSecret(val as any)) {
      findings.push({ file, field: `${prefix}.${key}`, kind: 'query' });
    } else if (val && typeof val === 'object') {
      scanQuery(val, `${prefix}.${key}`, file, config, findings);
    }
  }
}


/** Flag sensitive query params and credential-like segments in a path/URL. */
function scanPath(
  rawPath: string,
  prefix: string,
  file: string,
  config: RedactionConfig | undefined,
  findings: RecordingFinding[]
): void {
  if (!rawPath) return;
  const noFrag = rawPath.split('#')[0];
  const qIdx = noFrag.indexOf('?');
  const pathname = qIdx === -1 ? noFrag : noFrag.slice(0, qIdx);
  for (const i of sensitivePathSegments(pathname)) {
    const prev = pathname.split('/')[i - 1] || 'segment';
    findings.push({ file, field: `${prefix}/${prev}/<redacted-segment>`, kind: 'path' });
  }
  if (qIdx !== -1) {
    for (const [key, val] of new URLSearchParams(noFrag.slice(qIdx + 1)).entries()) {
      if (isSensitiveQueryParam(key, config) && isRawSecret(val)) {
        findings.push({ file, field: `${prefix}?${key}`, kind: 'path' });
      }
    }
  }
}

/** Extract curl flag arguments in common quoting styles: --flag 'x',
 * --flag "x", --flag=x, -H 'x', and bare unquoted values. */
function curlFlagValues(curl: string, flags: string[]): string[] {
  const values: string[] = [];
  const flagAlt = flags.map((f) => f.replace(/-/g, '\\-')).join('|');
  const re = new RegExp(
    `(?:^|\\s)(?:${flagAlt})(?:=|\\s+)(?:'([^']*)'|"([^"]*)"|(\\S+))`,
    'g'
  );
  for (const match of curl.matchAll(re)) {
    values.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return values;
}

function scanCurl(
  curl: string,
  file: string,
  config: RedactionConfig | undefined,
  findings: RecordingFinding[]
): void {
  if (!curl) return;
  for (const header of curlFlagValues(curl, ['--header', '-H'])) {
    const colon = header.indexOf(':');
    if (colon === -1) continue;
    const name = header.slice(0, colon).trim();
    const value = header.slice(colon + 1).trim();
    if (name.toLowerCase() === 'cookie') {
      for (const seg of value.split(';')) {
        const eq = seg.indexOf('=');
        const cookieName = eq === -1 ? '' : seg.slice(0, eq).trim();
        if (eq !== -1 && isSensitiveCookieName(cookieName, config) && isRawSecret(seg.slice(eq + 1).trim())) {
          findings.push({ file, field: `curl.cookie.${cookieName}`, kind: 'curl' });
        }
      }
    } else if (isSensitiveHeaderName(name, config) && isRawSecret(value)) {
      findings.push({ file, field: `curl.${name.toLowerCase()}`, kind: 'curl' });
    }
  }
  for (const body of curlFlagValues(curl, [
    '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode', '-d',
  ])) {
    if (body && body !== '<binary data omitted>') {
      scanBody(body, 'curl.body', file, config, findings);
    }
  }
  for (const url of curlFlagValues(curl, ['--url'])) {
    scanPath(url, 'curl.url', file, config, findings);
  }
  // Bare URL token (curl https://...?api_key=...) with no --url flag.
  for (const match of curl.matchAll(/https?:\/\/[^\s'"]+/g)) {
    scanPath(match[0], 'curl.url', file, config, findings);
  }
}

export function scanTestCase(
  testCase: any,
  file: string,
  config?: RedactionConfig
): RecordingFinding[] {
  const findings: RecordingFinding[] = [];
  scanHeaders(testCase?.request?.headers, 'request.headers', file, config, findings);
  scanHeaders(testCase?.response?.headers, 'response.headers', file, config, findings);
  scanBody(testCase?.request?.body, 'request.body', file, config, findings);
  scanBody(testCase?.response?.body, 'response.body', file, config, findings);
  scanQuery(testCase?.request?.query, 'request.query', file, config, findings);
  const reqPath: string = testCase?.request?.path || '';
  scanPath(reqPath, 'request.path', file, config, findings);
  // The embedded curl duplicates request headers/body; flag raw values there
  // too, since a fixture can leak through curl alone.
  scanCurl(testCase?.curl || '', file, config, findings);
  return findings.filter(
    (f, i) => findings.findIndex((g) => g.file === f.file && g.field === f.field) === i
  );
}

function fixtureFiles(vantageDir: string): string[] {
  if (!fs.existsSync(vantageDir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(vantageDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^test-set-\d+$/.test(entry.name)) continue;
    const testsDir = path.join(vantageDir, entry.name, 'tests');
    if (!fs.existsSync(testsDir)) continue;
    for (const f of fs.readdirSync(testsDir)) {
      if (f.endsWith('.yaml')) files.push(path.join(testsDir, f));
    }
  }
  return files.sort();
}

/** Scan all fixtures under a .vantage directory. Values are never returned. */
export function scanRecordings(
  vantageDir: string,
  config?: RedactionConfig
): RecordingFinding[] {
  const findings: RecordingFinding[] = [];
  for (const file of fixtureFiles(vantageDir)) {
    let parsed: any;
    try {
      parsed = yaml.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error('not a fixture');
    } catch {
      // Never silently skip: an unscanned fixture is a finding, reported
      // without exposing its contents.
      findings.push({ file, field: '(unscanned: malformed YAML)', kind: 'unscanned' });
      continue;
    }
    findings.push(...scanTestCase(parsed, file, config));
  }
  return findings;
}

/**
 * Rewrite every fixture that has findings through the recording sanitizer
 * (curl rebuilt from the sanitized request). Returns migrated file paths.
 * This does not un-leak secrets that were already committed — rotate them.
 */
export function migrateRecordings(
  vantageDir: string,
  config?: RedactionConfig
): string[] {
  const migrated: string[] = [];
  for (const file of fixtureFiles(vantageDir)) {
    let parsed: any;
    try {
      parsed = yaml.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error('not a fixture');
    } catch {
      // Leave malformed fixtures byte-identical; scanRecordings reports
      // them as unscanned findings so --fix still exits non-zero.
      continue;
    }
    if (scanTestCase(parsed, file, config).length === 0) continue;
    const sanitized = sanitizeTestCase(parsed, config);
    sanitized.curl = buildCurl(sanitized.request, parsed.metadata?.app_port ?? null);
    fs.writeFileSync(file, yaml.stringify(sanitized), 'utf8');
    migrated.push(file);
  }
  return migrated;
}
