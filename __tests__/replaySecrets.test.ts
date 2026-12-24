import { execFile, execSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { REDACTED, sanitizeTestCase } from '../src/engine/redaction.js';
import {
  MissingReplaySecretError,
  resolveForReplay,
  validateReplaySecrets,
} from '../src/engine/replaySecrets.js';
import { migrateRecordings, scanRecordings } from '../src/engine/doctor.js';
import { loadTestCases, saveTestCase } from '../src/engine/storage.js';
import { runTest } from '../src/engine/replayEngine.js';
import { mergeConfig } from '../src/engine/config.js';

const SECRET = 'test-secret-DO-NOT-PERSIST';

function recordedRequest() {
  return sanitizeTestCase({
    request: {
      method: 'POST',
      path: `/api/login?api_key=${SECRET}&page=2`,
      headers: {
        authorization: `Bearer ${SECRET}`,
        cookie: `session=${SECRET}; theme=dark`,
        'x-api-key': SECRET,
        'content-type': 'application/json',
      },
      body: { user: { token: SECRET }, password: SECRET, name: 'deb' },
      query: { api_key: SECRET, page: '2' },
    },
    response: { status: 200, headers: {}, body: { ok: true } },
  }).request;
}

const CONFIG = {
  secrets: {
    'headers.authorization': 'VANTAGE_AUTH_TOKEN',
    'headers.cookie.session': 'VANTAGE_SESSION',
    'body.user.token': 'VANTAGE_USER_TOKEN',
    'body.password': 'VANTAGE_PASSWORD',
    'query.api_key': 'VANTAGE_API_KEY',
  },
};
const ENV = {
  VANTAGE_AUTH_TOKEN: 'Bearer injected-token',
  VANTAGE_SESSION: 'injected-session',
  VANTAGE_USER_TOKEN: 'injected-user-token',
  VANTAGE_PASSWORD: 'injected-password',
  VANTAGE_API_KEY: 'injected-api-key',
};

describe('resolveForReplay', () => {
  it('restores mapped placeholders from env: header, cookie, body, query, path', () => {
    const req = resolveForReplay(recordedRequest(), CONFIG, ENV);
    expect(req.headers.authorization).toBe('Bearer injected-token');
    // ordinary cookies survive recording and replay; session is injected
    expect(req.headers.cookie).toBe('session=injected-session; theme=dark');
    expect(req.body.user.token).toBe('injected-user-token');
    expect(req.body.password).toBe('injected-password');
    expect(req.body.name).toBe('deb');
    expect(req.query.api_key).toBe('injected-api-key');
    expect(req.path).toContain('api_key=injected-api-key');
    expect(JSON.stringify(req)).not.toContain(REDACTED);
    expect(JSON.stringify(req)).not.toContain(SECRET);
  });

  it('strips unmapped placeholders everywhere, never sends them literally', () => {
    const req = resolveForReplay(recordedRequest(), undefined, {});
    expect(JSON.stringify(req)).not.toContain(REDACTED);
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers['x-api-key']).toBeUndefined();
    expect(req.headers.cookie).toBe('theme=dark');
    expect(req.body.password).toBeUndefined();
    expect(req.body.user.token).toBeUndefined();
    expect(req.query.api_key).toBeUndefined();
    expect(req.path).toBe('/api/login?page=2');
  });

  it('throws MISSING_REPLAY_SECRET naming path and env var, never a value', () => {
    let err: any;
    try {
      resolveForReplay(recordedRequest(), CONFIG, { VANTAGE_AUTH_TOKEN: 'Bearer x' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MissingReplaySecretError);
    expect(err.code).toBe('MISSING_REPLAY_SECRET');
    expect(err.message).toContain('VANTAGE_SESSION');
    expect(err.message).toContain('headers.cookie.session');
    expect(err.message).not.toContain('Bearer x');
    expect(err.missing).toHaveLength(4);
  });

  it('does not require env vars for paths absent from the case', () => {
    const req = recordedRequest();
    req.headers = { 'content-type': 'application/json' };
    req.body = { name: 'deb' };
    req.query = {};
    req.path = '/api/login';
    expect(() => validateReplaySecrets([{ request: req }], CONFIG, {})).not.toThrow();
  });

  it('mergeConfig preserves replay.secrets', () => {
    const merged = mergeConfig({ replay: CONFIG } as any);
    expect(merged.replay?.secrets).toEqual(CONFIG.secrets);
    expect(merged.redaction?.enabled).toBe(true);
  });
});

describe('replay e2e: record -> placeholder fixture -> env injection -> sanitized report', () => {
  function startTarget(capture: { hits: number; headers?: any; body?: string }) {
    return new Promise<{ server: http.Server; port: number }>((resolve) => {
      const server = http.createServer((req, res) => {
        capture.hits++;
        capture.headers = req.headers;
        let data = '';
        req.on('data', (c) => (data += c));
        req.on('end', () => {
          capture.body = data;
          res.writeHead(200, { 'content-type': 'application/json' });
          // Live response carries a fresh secret; comparison must sanitize it.
          res.end(JSON.stringify({ ok: true, access_token: 'fresh-live-secret' }));
        });
      });
      server.listen(0, '127.0.0.1', () =>
        resolve({ server, port: (server.address() as any).port })
      );
    });
  }

  it('injects the env secret, fixture and result contain no secret', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-pr2-'));
    const setDir = path.join(dir, 'test-set-0');
    saveTestCase(setDir, {
      request: {
        method: 'POST',
        path: '/api/login',
        headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
        body: { password: SECRET, name: 'deb' },
        query: {},
      },
      response: { status: 200, headers: {}, body: { ok: true, access_token: SECRET } },
    });
    const fixture = fs.readFileSync(
      path.join(setDir, 'tests', fs.readdirSync(path.join(setDir, 'tests'))[0]),
      'utf8'
    );
    expect(fixture).not.toContain(SECRET);
    expect(fixture).toContain(REDACTED);

    const [testCase] = loadTestCases(setDir);
    const capture: any = { hits: 0 };
    const { server, port } = await startTarget(capture);
    try {
      const result = await runTest(
        testCase,
        `http://127.0.0.1:${port}`,
        { headers: [], body_fields: [] },
        {},
        { secrets: { 'headers.authorization': 'VANTAGE_AUTH_TOKEN', 'body.password': 'VANTAGE_PASSWORD' } },
        { VANTAGE_AUTH_TOKEN: 'Bearer injected-token', VANTAGE_PASSWORD: 'injected-password' }
      );
      expect(capture.hits).toBe(1);
      expect(capture.headers.authorization).toBe('Bearer injected-token');
      expect(JSON.parse(capture.body).password).toBe('injected-password');
      expect(result.passed).toBe(true);
      const report = JSON.stringify(result);
      expect(report).not.toContain('fresh-live-secret');
      expect(report).not.toContain('injected-token');
      expect(report).not.toContain(SECRET);
    } finally {
      server.close();
    }
  });

  it('missing env secret: zero HTTP requests, MISSING_REPLAY_SECRET result', async () => {
    const capture: any = { hits: 0 };
    const { server, port } = await startTarget(capture);
    try {
      const testCase: any = {
        id: 'post-api-login-1',
        metadata: { created_at: new Date().toISOString(), app_port: null, vantage_version: '1.0.3' },
        request: recordedRequest(),
        response: { status: 200, headers: {}, body: { ok: true } },
        curl: '',
      };
      const result = await runTest(
        testCase,
        `http://127.0.0.1:${port}`,
        { headers: [], body_fields: [] },
        {},
        CONFIG,
        {}
      );
      expect(capture.hits).toBe(0);
      expect(result.passed).toBe(false);
      expect(result.failureCategory).toBe('MISSING_REPLAY_SECRET');
      expect(JSON.stringify(result)).not.toContain(SECRET);
    } finally {
      server.close();
    }
  });
});

describe('doctor: legacy recording scan and migration', () => {
  function legacyDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-doctor-'));
    const testsDir = path.join(dir, 'test-set-0', 'tests');
    fs.mkdirSync(testsDir, { recursive: true });
    const legacy = {
      id: 'post-api-login-1',
      metadata: { created_at: new Date().toISOString(), app_port: 3000, vantage_version: '1.0.2' },
      request: {
        method: 'POST',
        path: `/api/login?api_key=${SECRET}`,
        headers: { authorization: `Bearer ${SECRET}`, cookie: `session=${SECRET}; theme=dark` },
        body: { password: SECRET, name: 'deb' },
        query: { api_key: SECRET },
      },
      response: {
        status: 200,
        headers: { 'set-cookie': `session=${SECRET}; Path=/; HttpOnly` },
        body: { access_token: SECRET },
      },
      curl: `curl --request POST \\\n  --header 'authorization: Bearer ${SECRET}'`,
    };
    fs.writeFileSync(path.join(testsDir, 'post-api-login-1.yaml'), yaml.stringify(legacy));
    return dir;
  }

  it('reports file + field for raw secrets, never the values', () => {
    const dir = legacyDir();
    const findings = scanRecordings(dir);
    const fields = findings.map((f) => f.field);
    expect(fields).toContain('request.headers.authorization');
    expect(fields).toContain('request.headers.cookie.session');
    expect(fields).toContain('request.body.password');
    expect(fields).toContain('request.query.api_key');
    expect(fields).toContain('request.path?api_key');
    expect(fields).toContain('response.headers.set-cookie.session');
    expect(fields).toContain('response.body.access_token');
    expect(fields).toContain('curl.authorization');
    expect(JSON.stringify(findings)).not.toContain(SECRET);
  });

  it('migrates fixtures to placeholders and rescans clean', () => {
    const dir = legacyDir();
    const migrated = migrateRecordings(dir);
    expect(migrated).toHaveLength(1);
    const content = fs.readFileSync(migrated[0], 'utf8');
    expect(content).not.toContain(SECRET);
    expect(content).toContain(REDACTED);
    expect(scanRecordings(dir)).toEqual([]);
    // Sanitized fixture is still a loadable test case.
    expect(loadTestCases(path.join(dir, 'test-set-0'))).toHaveLength(1);
  });

  it('clean fixtures produce no findings and are not rewritten', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-doctor-clean-'));
    const setDir = path.join(dir, 'test-set-0');
    saveTestCase(setDir, {
      request: {
        method: 'GET',
        path: '/api/me',
        headers: { authorization: `Bearer ${SECRET}` },
        body: {},
        query: {},
      },
      response: { status: 200, headers: {}, body: { ok: true } },
    });
    expect(scanRecordings(dir)).toEqual([]);
    expect(migrateRecordings(dir)).toEqual([]);
  });
});

describe('query resolution: path is source of truth', () => {
  const cfg = { secrets: { 'query.api_key': 'VANTAGE_API_KEY' } };
  const base = () => ({
    method: 'GET', path: '/api/me', headers: {}, body: {}, query: {},
  }) as any;

  it('resolves placeholder only in path, query map empty', () => {
    const req = base();
    req.path = `/api/me?api_key=${REDACTED}&page=2`;
    const out = resolveForReplay(req, cfg, { VANTAGE_API_KEY: 'injected' });
    expect(out.path).toBe('/api/me?api_key=injected&page=2');
    expect(out.query.api_key).toBe('injected');
  });

  it('syncs stale path value when placeholder is only in query map', () => {
    const req = base();
    req.path = '/api/me?api_key=stale-value&page=2';
    req.query = { api_key: REDACTED, page: '2' };
    const out = resolveForReplay(req, cfg, { VANTAGE_API_KEY: 'injected' });
    expect(out.path).toBe('/api/me?api_key=injected&page=2');
    expect(JSON.stringify(out)).not.toContain('stale-value');
  });

  it('repeated params: redacted occurrences injected, ordinary ones kept', () => {
    const req = base();
    req.path = `/api/me?api_key=${REDACTED}&api_key=other&api_key=${REDACTED}`;
    req.query = { api_key: REDACTED };
    const out = resolveForReplay(req, cfg, { VANTAGE_API_KEY: 'injected' });
    expect(out.path).toBe('/api/me?api_key=injected&api_key=other&api_key=injected');
  });

  it('URL-encodes injected values and preserves fragments', () => {
    const req = base();
    req.path = `/api/me?api_key=${REDACTED}#section`;
    const out = resolveForReplay(req, cfg, { VANTAGE_API_KEY: 'a b&c=d' });
    expect(out.path).toContain('api_key=a+b%26c%3Dd');
    expect(out.path.endsWith('#section')).toBe(true);
    expect(out.query.api_key).toBe('a b&c=d');
  });

  it('whitespace-only env values count as missing, real spaces preserved', () => {
    const req = base();
    req.path = `/api/me?api_key=${REDACTED}`;
    expect(() => resolveForReplay(req, cfg, { VANTAGE_API_KEY: '   ' }))
      .toThrow(/MISSING_REPLAY_SECRET/);
    expect(() => validateReplaySecrets([{ request: req }], cfg, { VANTAGE_API_KEY: '\t\n' }))
      .toThrow(/MISSING_REPLAY_SECRET/);
    const out = resolveForReplay(req, cfg, { VANTAGE_API_KEY: ' padded ' });
    expect(out.query.api_key).toBe(' padded ');
  });
});

describe('doctor: malformed fixtures and wider curl scan', () => {
  function dirWith(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-doctor2-'));
    const testsDir = path.join(dir, 'test-set-0', 'tests');
    fs.mkdirSync(testsDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(testsDir, name), content);
    }
    return dir;
  }

  it('reports malformed YAML as unscanned, --fix leaves it byte-identical', () => {
    const broken = 'request: [unclosed\n\t- bad: : :\n';
    const dir = dirWith({ 'broken.yaml': broken });
    const findings = scanRecordings(dir);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe('unscanned');
    expect(JSON.stringify(findings)).not.toContain('unclosed');
    expect(migrateRecordings(dir)).toEqual([]);
    const after = fs.readFileSync(path.join(dir, 'test-set-0', 'tests', 'broken.yaml'), 'utf8');
    expect(after).toBe(broken);
    // Still reported after --fix, so the CLI exits non-zero.
    expect(scanRecordings(dir)).toHaveLength(1);
  });

  it('scans curl -H double-quoted, --data bodies, URL query and path segments', () => {
    const fixture = {
      id: 'get-api-me-1',
      metadata: { created_at: new Date().toISOString(), app_port: 3000, vantage_version: '1.0.2' },
      request: {
        method: 'POST',
        path: `/api/reset/token/${SECRET}`,
        headers: { cookie: `theme=dark; session=${SECRET}` },
        body: {},
        query: {},
      },
      response: { status: 200, headers: {}, body: {} },
      curl: [
        `curl --request POST --url 'http://localhost:3000/api/login?api_key=${SECRET}'`,
        `  -H "authorization: Bearer ${SECRET}"`,
        `  --data-raw '{"password":"${SECRET}"}'`,
        `  --data 'otp=123456&api_key=${SECRET}'`,
      ].join(' \\\n'),
    };
    const dir = dirWith({ 'get-api-me-1.yaml': yaml.stringify(fixture) });
    const fields = scanRecordings(dir).map((f) => f.field);
    expect(fields).toContain('request.path/token/<redacted-segment>');
    expect(fields).toContain('request.headers.cookie.session');
    expect(fields).not.toContain('request.headers.cookie.theme');
    expect(fields).toContain('curl.authorization');
    expect(fields).toContain('curl.body.password');
    expect(fields).toContain('curl.body.api_key');
    expect(fields).toContain('curl.url?api_key');
    expect(JSON.stringify(scanRecordings(dir))).not.toContain(SECRET);
    // --fix migrates and rescans clean (path segment + rebuilt curl).
    expect(migrateRecordings(dir)).toHaveLength(1);
    expect(scanRecordings(dir)).toEqual([]);
    const content = fs.readFileSync(path.join(dir, 'test-set-0', 'tests', 'get-api-me-1.yaml'), 'utf8');
    expect(content).not.toContain(SECRET);
    expect(content).toContain('theme=dark');
  });
});

describe('CLI: missing secret blocks app command and pre_test', () => {
  it('exits non-zero, spawns nothing, sends zero HTTP requests', async () => {
    const repoRoot = path.join(__dirname, '..');
    const cli = path.join(repoRoot, 'dist', 'cli.js');
    if (!fs.existsSync(cli)) {
      execSync('npx tsc', { cwd: repoRoot, stdio: 'inherit' });
    }
    let hits = 0;
    const target = http.createServer((_req, res) => { hits++; res.end('{}'); });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const port = (target.address() as any).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-cli-missing-'));
    try {
      const testsDir = path.join(dir, '.vantage', 'test-set-0', 'tests');
      fs.mkdirSync(testsDir, { recursive: true });
      fs.writeFileSync(path.join(testsDir, 'get-api-me-1.yaml'), yaml.stringify({
        id: 'get-api-me-1',
        metadata: { created_at: new Date().toISOString(), app_port: port, vantage_version: '1.0.3' },
        request: {
          method: 'GET', path: '/api/me',
          headers: { authorization: REDACTED }, body: {}, query: {},
        },
        response: { status: 200, headers: {}, body: { ok: true } },
        curl: '',
      }));
      const appMarker = path.join(dir, 'app-ran');
      const preMarker = path.join(dir, 'pre-ran');
      fs.writeFileSync(path.join(dir, '.vantage', 'vantage.config.yaml'), yaml.stringify({
        version: 1,
        app_port: port,
        replay: { secrets: { 'headers.authorization': 'VANTAGE_MISSING_TOKEN_XYZ' } },
        scripts: { pre_test: `touch ${preMarker}` },
      }));
      const env = { ...process.env };
      delete env.VANTAGE_MISSING_TOKEN_XYZ;
      const { code, output } = await new Promise<{ code: number; output: string }>((resolve) => {
        execFile(
          process.execPath,
          [cli, 'test', '--ci', '-c', `touch ${appMarker}`, '--target', `http://127.0.0.1:${port}`],
          { cwd: dir, env, timeout: 30000 },
          (err: any, stdout, stderr) =>
            resolve({ code: err ? err.code ?? 1 : 0, output: `${stdout}\n${stderr}` })
        );
      });
      // Ink renders to a TTY stream, so assert on behaviour, not output:
      // non-zero exit, app/pre_test never ran, zero HTTP requests.
      expect(code).not.toBe(0);
      void output;
      expect(fs.existsSync(appMarker)).toBe(false);
      expect(fs.existsSync(preMarker)).toBe(false);
      expect(hits).toBe(0);
    } finally {
      target.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
