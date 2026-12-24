import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import {
  REDACTED,
  isOpaqueBody,
  sanitizeBody,
  sanitizeHeaders,
  sanitizePath,
  sanitizeQuery,
  splitSetCookieString,
  stripRedactedHeadersForReplay,
  warnIfRedactionDisabled,
} from '../src/engine/redaction.js';
import { saveTestCase, saveTestReport } from '../src/engine/storage.js';
import { startRecordServer } from '../src/engine/recordServer.js';
import { runTest } from '../src/engine/replayEngine.js';
import { saveJUnitReport } from '../src/engine/junitWriter.js';
import { createVantageMiddleware } from '../src/sdk/express.js';
import { jestGenerator } from '../src/generators/jest.js';
import { pytestGenerator } from '../src/generators/pytest.js';

const SECRET = 'test-secret-DO-NOT-PERSIST';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-redaction-it-'));
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as any).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForFile(dir: string, timeoutMs = 5000): Promise<string> {
  const testsDir = path.join(dir, 'tests');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(testsDir)) {
      const files = fs.readdirSync(testsDir).filter((f) => f.endsWith('.yaml'));
      if (files.length > 0) return fs.readFileSync(path.join(testsDir, files[0]), 'utf8');
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('recorded fixture never appeared');
}

describe('Set-Cookie hardening', () => {
  it('splits combined cookies without breaking Expires dates', () => {
    const combined =
      `session=${SECRET}; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly, ` +
      `refresh=${SECRET}; Path=/auth; Secure`;
    expect(splitSetCookieString(combined)).toHaveLength(2);
    const out = sanitizeHeaders({ 'set-cookie': combined })['set-cookie'];
    expect(out).not.toContain(SECRET);
    expect(out).toContain('Expires=Wed, 21 Oct 2026 07:28:00 GMT');
    expect(out).toContain(`session=${REDACTED}`);
    expect(out).toContain(`refresh=${REDACTED}`);
    expect(out).toContain('HttpOnly');
  });

  it('handles array values, = in values, empty values, unusual names', () => {
    const out = sanitizeHeaders({
      'set-cookie': [
        `my-session.v2=${SECRET}==; Path=/`,
        'auth_token=; Path=/',
        `weird!token=${SECRET}; HttpOnly`,
        'theme=dark; Path=/',
      ],
    })['set-cookie'];
    expect(Array.isArray(out)).toBe(true);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out[0]).toContain(`my-session.v2=${REDACTED}`);
    expect(out[1]).toContain(`auth_token=${REDACTED}`);
    expect(out[3]).toContain('theme=dark');
  });
});

describe('expanded fields and false positives', () => {
  it('redacts newly covered credential fields', () => {
    const body = sanitizeBody({
      access_key_id: SECRET,
      secretAccessKey: SECRET,
      jwt: SECRET,
      bearer: SECRET,
      session_token: SECRET,
      session: SECRET,
      secret_key: SECRET,
      access_key: SECRET,
      username: 'deb',
    });
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(body.username).toBe('deb');
  });

  it('keeps operational headers like X-Authentication-Mode', () => {
    const headers = sanitizeHeaders({
      'X-Authentication-Mode': 'oauth2',
      'X-Internal-Access-Token': SECRET,
      'X-Request-Id': 'keep',
    });
    expect(headers['X-Authentication-Mode']).toBe('oauth2');
    expect(headers['X-Internal-Access-Token']).toBe(REDACTED);
    expect(headers['X-Request-Id']).toBe('keep');
  });

  it('recurses nested query objects and preserves repeated path params', () => {
    expect(sanitizeQuery({ filter: { api_key: SECRET, page: 2 }, tags: ['a'] })).toEqual({
      filter: { api_key: REDACTED, page: 2 },
      tags: ['a'],
    });
    const p = sanitizePath(`/cb?code=${SECRET}&code=${SECRET}&state=ok#frag`);
    expect(p).not.toContain(SECRET);
    expect(p.match(/code=/g)).toHaveLength(2);
    expect(p).toContain('state=ok');
    expect(p).toContain('#frag');
  });

  it('flags opaque bodies and warns loudly on opt-out', () => {
    expect(isOpaqueBody(`password: ${SECRET}`)).toBe(true);
    expect(isOpaqueBody(`<access_token>${SECRET}</access_token>`)).toBe(true);
    expect(isOpaqueBody(JSON.stringify({ a: 1 }))).toBe(false);
    expect(isOpaqueBody('a=1&b=2')).toBe(false);
    const warnings: string[] = [];
    expect(warnIfRedactionDisabled({ enabled: false }, (m) => warnings.push(m))).toBe(true);
    expect(warnings[0]).toContain('WARNING');
    expect(warnIfRedactionDisabled({}, (m) => warnings.push(m))).toBe(false);
  });

  it('binary bodies stay byte-identical through sanitize and persistence', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 10, 13]);
    expect(sanitizeBody(bytes)).toBe(bytes);
    const dir = tmpDir();
    try {
      const id = saveTestCase(dir, {
        request: { method: 'POST', path: '/bin', headers: {}, body: bytes, query: {} },
        response: { status: 200, headers: {}, body: bytes },
      } as any, 3000, {});
      const yaml = fs.readFileSync(path.join(dir, 'tests', `${id}.yaml`), 'utf8');
      const b64 = yaml.match(/base64,([A-Za-z0-9+/=]+)/)![1];
      expect(Buffer.from(b64, 'base64').equals(bytes)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('compound cookie replay protection', () => {
  it('strips redacted cookie components, keeps the rest', () => {
    const out = stripRedactedHeadersForReplay({
      Cookie: `session=${REDACTED}; theme=dark; refresh=${REDACTED}`,
      Authorization: REDACTED,
      'X-Custom': `prefix-${REDACTED}`,
      'X-Keep': 'yes',
    });
    expect(out).toEqual({ Cookie: 'theme=dark', 'X-Keep': 'yes' });
    const all = stripRedactedHeadersForReplay({ Cookie: `session=${REDACTED}` });
    expect(all).toEqual({});
  });
});

describe('legacy export with custom config', () => {
  it('applies custom redaction rules in Jest and pytest exports', () => {
    const legacy = {
      id: 'post-api-login-1',
      metadata: { created_at: new Date().toISOString(), app_port: 3000, vantage_version: '1.0.3' },
      request: {
        method: 'POST',
        path: '/api/login',
        headers: { 'x-custom-auth': SECRET },
        body: { otp: SECRET, password: SECRET },
        query: {},
      },
      response: { status: 200, headers: {}, body: { ok: true } },
      curl: '',
    } as any;
    const cfg = { headers: ['x-custom-auth'], body_fields: ['otp'] };
    for (const gen of [jestGenerator, pytestGenerator]) {
      const files = gen.generate([legacy], { redactionConfig: cfg });
      for (const file of files) expect(file.content).not.toContain(SECRET);
    }
  });
});

describe('proxy recording integration', () => {
  it('persists a sanitized fixture through the real proxy path', async () => {
    const dir = tmpDir();
    const targetPort = await freePort();
    const recordPort = await freePort();
    const target = http.createServer((req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': [
          `session=${SECRET}; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly`,
          `refresh=${SECRET}; Secure`,
        ],
      });
      res.end(JSON.stringify({ access_token: SECRET, status: 'ok' }));
    });
    await new Promise<void>((r) => target.listen(targetPort, '127.0.0.1', r));
    const server = startRecordServer(recordPort, dir, targetPort, targetPort, () => {}, {
      headers: ['x-custom-auth'],
      body_fields: ['otp'],
      query_params: ['session_ref'],
    });
    try {
      const res = await fetch(
        `http://127.0.0.1:${recordPort}/api/login?session_ref=${SECRET}&next=/home`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${SECRET}`,
            'x-custom-auth': SECRET,
            cookie: `session=${SECRET}; theme=dark`,
          },
          body: JSON.stringify({ otp: SECRET, password: SECRET, email: 'a@b.c' }),
        }
      );
      expect(res.status).toBe(200);
      const yaml = await waitForFile(dir);
      expect(yaml).not.toContain(SECRET);
      expect(yaml).toContain(REDACTED);
      expect(yaml).toContain('Expires=Wed, 21 Oct 2026');
      expect(yaml).toContain('a@b.c');
    } finally {
      server.close();
      target.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Express SDK recording integration', () => {
  it('persists a sanitized fixture through SDK + record server, custom rules additive', async () => {
    const dir = tmpDir();
    const cfg = { headers: ['x-custom-auth'], body_fields: ['otp'], query_params: ['session_ref'] };
    const recordServer = startRecordServer(6789, dir, 3000, undefined, () => {}, cfg);
    const app = express();
    app.use(express.json());
    process.env.VANTAGE_MODE = 'record';
    app.use(createVantageMiddleware(cfg));
    app.post('/api/login', (req, res) => {
      res.setHeader('set-cookie', `session=${SECRET}; HttpOnly; Path=/`);
      res.json({ access_token: SECRET, status: 'ok' });
    });
    const appPort = await freePort();
    const appServer = app.listen(appPort, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${appPort}/api/login?session_ref=${SECRET}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${SECRET}`,
          'x-custom-auth': SECRET,
          cookie: `session=${SECRET}`,
        },
        body: JSON.stringify({ otp: SECRET, password: SECRET }),
      });
      expect(res.status).toBe(200);
      const yaml = await waitForFile(dir);
      expect(yaml).not.toContain(SECRET);
      expect(yaml).toContain(REDACTED);
    } finally {
      delete process.env.VANTAGE_MODE;
      appServer.close();
      recordServer.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('replay failure report safety', () => {
  it('never sends compound placeholder and never reports the live secret', async () => {
    let seenHeaders: http.IncomingHttpHeaders = {};
    const target = http.createServer((req, res) => {
      seenHeaders = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'fresh-secret-123',
          auth: 'Bearer fresh-secret-123',
          status: 'failure',
        })
      );
    });
    const port = await freePort();
    await new Promise<void>((r) => target.listen(port, '127.0.0.1', r));
    const dir = tmpDir();
    let reportPath = '';
    try {
      const testCase = {
        id: 'get-api-me-1',
        metadata: { created_at: new Date().toISOString(), app_port: port, vantage_version: '1.0.3' },
        request: {
          method: 'GET',
          path: '/api/me',
          headers: {
            Authorization: REDACTED,
            Cookie: `session=${REDACTED}; theme=dark`,
          },
          body: {},
          query: {},
        },
        response: {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: { access_token: REDACTED, auth: REDACTED, status: 'success' },
        },
        curl: '',
      } as any;
      const result = await runTest(testCase, `http://127.0.0.1:${port}`, { headers: [], body_fields: [] }, {});
      expect(result.passed).toBe(false);
      expect(JSON.stringify(seenHeaders)).not.toContain(REDACTED);
      expect(seenHeaders.cookie).toBe('theme=dark');
      expect(seenHeaders.authorization).toBeUndefined();

      reportPath = saveTestReport(0, [result]);
      const reportYaml = fs.readFileSync(reportPath, 'utf8');
      expect(reportYaml).not.toContain('fresh-secret-123');
      expect(reportYaml).toContain('failure');

      const junitPath = saveJUnitReport(0, [result], dir);
      const junit = fs.readFileSync(junitPath, 'utf8');
      expect(junit).not.toContain('fresh-secret-123');
      expect(junit).toContain('failure');
    } finally {
      target.close();
      if (reportPath) fs.rmSync(path.dirname(reportPath), { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
