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
  isSensitiveBodyField,
  isSensitiveHeaderName,
  isSensitiveQueryParam,
  sanitizeTestCase,
  splitSetCookieString,
} from './redaction.js';
import { buildCurl } from './storage.js';

export interface RecordingFinding {
  file: string;
  field: string;
  kind: 'header' | 'cookie' | 'body' | 'query' | 'path' | 'curl';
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
        if (eq !== -1 && isRawSecret(seg.slice(eq + 1).trim())) {
          findings.push({ file, field: `${prefix}.cookie.${seg.slice(0, eq).trim()}`, kind: 'cookie' });
        }
      }
    } else if (lower === 'set-cookie') {
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        for (const cookie of splitSetCookieString(String(v))) {
          const first = cookie.split(';')[0];
          const eq = first.indexOf('=');
          if (eq !== -1 && isRawSecret(first.slice(eq + 1).trim())) {
            findings.push({ file, field: `${prefix}.set-cookie.${first.slice(0, eq).trim()}`, kind: 'cookie' });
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
    const trimmed = body.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        scanBody(JSON.parse(trimmed), prefix, file, config, findings);
        return;
      } catch { /* opaque: cannot scan reliably, documented limit */ }
    }
    if (trimmed && !/[\s<>]/.test(trimmed) && trimmed.includes('=')) {
      for (const [key, val] of new URLSearchParams(trimmed).entries()) {
        if (isSensitiveBodyField(key, config) && isRawSecret(val)) {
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
      if (isSensitiveBodyField(key, config) && isRawSecret(val as any)) {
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
  if (reqPath.includes('?')) {
    for (const [key, val] of new URLSearchParams(reqPath.split('?', 2)[1]).entries()) {
      if (isSensitiveQueryParam(key, config) && isRawSecret(val)) {
        findings.push({ file, field: `request.path?${key}`, kind: 'path' });
      }
    }
  }
  // The embedded curl duplicates request headers/body; flag raw values there
  // too, since a fixture can leak through curl alone.
  const curl: string = testCase?.curl || '';
  for (const match of curl.matchAll(/--header '([^:]+): ([^']*)'/g)) {
    const [, name, value] = match;
    if (name.toLowerCase() === 'cookie') {
      for (const seg of value.split(';')) {
        const eq = seg.indexOf('=');
        if (eq !== -1 && isRawSecret(seg.slice(eq + 1).trim())) {
          findings.push({ file, field: `curl.cookie.${seg.slice(0, eq).trim()}`, kind: 'curl' });
        }
      }
    } else if (isSensitiveHeaderName(name, config) && isRawSecret(value)) {
      findings.push({ file, field: `curl.${name.toLowerCase()}`, kind: 'curl' });
    }
  }
  return findings;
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
    } catch {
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
    } catch {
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
