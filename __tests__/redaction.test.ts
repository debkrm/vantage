import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import {
  REDACTED,
  sanitizeBody,
  sanitizeHeaders,
  sanitizePath,
  sanitizeQuery,
  sanitizeTestCase,
} from '../src/engine/redaction.js';
import { migrateRecordings, scanRecordings } from '../src/engine/doctor.js';
import { saveTestCase } from '../src/engine/storage.js';
import { mergeConfig } from '../src/engine/config.js';
import { jestGenerator } from '../src/generators/jest.js';
import { pytestGenerator } from '../src/generators/pytest.js';

const SECRET = 'test-secret-DO-NOT-PERSIST';

function recordedPair() {
  return {
    request: {
      method: 'POST',
      path: `/api/login?access_token=${SECRET}&next=/home`,
      headers: {
        Authorization: `Bearer ${SECRET}`,
        'x-api-key': SECRET,
        'X-Internal-Access-Token': SECRET,
        Cookie: `session=${SECRET}; theme=dark`,
        'Content-Type': 'application/json',
      },
      query: { access_token: SECRET, next: '/home' },
      body: { email: 'a@b.c', password: SECRET, nested: { refreshToken: SECRET } },
    },
    response: {
      status: 200,
      headers: {
        'set-cookie': `session=${SECRET}; HttpOnly; Secure; SameSite=Lax; Path=/`,
        'content-type': 'application/json',
      },
      body: { access_token: SECRET, user: { id: 1, card_number: SECRET } },
    },
  };
}

describe('redaction defaults', () => {
  it('redacts credential headers case-insensitively, including custom names', () => {
    const headers = sanitizeHeaders({
      AUTHORIZATION: `Bearer ${SECRET}`,
      'X-Csrf-Token': SECRET,
      'X-Internal-Access-Token': SECRET,
      'X-Request-Id': 'keep-me',
    });
    expect(headers.AUTHORIZATION).toBe(REDACTED);
    expect(headers['X-Csrf-Token']).toBe(REDACTED);
    expect(headers['X-Internal-Access-Token']).toBe(REDACTED);
    expect(headers['X-Request-Id']).toBe('keep-me');
  });

  it('redacts sensitive cookie values, preserves ordinary cookies and attributes', () => {
    const headers = sanitizeHeaders({
      cookie: `session=${SECRET}; theme=dark; locale=en`,
      'set-cookie': `session=${SECRET}; HttpOnly; Secure; SameSite=Lax; Path=/`,
    });
    expect(headers.cookie).toBe(`session=${REDACTED}; theme=dark; locale=en`);
    expect(headers['set-cookie']).toBe(
      `session=${REDACTED}; HttpOnly; Secure; SameSite=Lax; Path=/`
    );
    expect(JSON.stringify(headers)).not.toContain(SECRET);
  });

  it('redacts secret and payment body fields recursively, any naming style', () => {
    const body = sanitizeBody({
      password: SECRET,
      user: { accessToken: SECRET, email: 'a@b.c' },
      items: [{ cvv: SECRET }],
    });
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(body.user.email).toBe('a@b.c');
    expect(body.password).toBe(REDACTED);
  });

  it('redacts JSON-string and form-encoded bodies', () => {
    expect(sanitizeBody(JSON.stringify({ token: SECRET }))).not.toContain(SECRET);
    const form = sanitizeBody(`user=deb&password=${SECRET}`);
    expect(form).not.toContain(SECRET);
    expect(form).toContain('user=deb');
  });

  it('redacts sensitive query params in query objects and paths', () => {
    expect(sanitizeQuery({ api_key: SECRET, page: '2' })).toEqual({
      api_key: REDACTED,
      page: '2',
    });
    const p = sanitizePath(`/cb?code=${SECRET}&state=ok`);
    expect(p).not.toContain(SECRET);
    expect(p).toContain('state=ok');
  });

  it('redacts configured custom cookie names, keeps ordinary Set-Cookie values', () => {
    const headers = sanitizeHeaders(
      {
        cookie: `myapp_login=${SECRET}; theme=dark`,
        'set-cookie': [`theme=dark; Path=/`, `myapp_login=${SECRET}; HttpOnly`],
      },
      { cookies: ['myapp_login'] }
    );
    expect(headers.cookie).toBe(`myapp_login=${REDACTED}; theme=dark`);
    expect(headers['set-cookie'][0]).toBe('theme=dark; Path=/');
    expect(headers['set-cookie'][1]).toBe(`myapp_login=${REDACTED}; HttpOnly`);
    expect(JSON.stringify(headers)).not.toContain(SECRET);
  });

  it('supports extra configured fields and headers', () => {
    const headers = sanitizeHeaders({ 'X-Custom': SECRET }, { headers: ['x-custom'] });
    expect(headers['X-Custom']).toBe(REDACTED);
    const body = sanitizeBody({ otp: SECRET }, { body_fields: ['otp'] });
    expect(body.otp).toBe(REDACTED);
  });

  it('opt-out leaves everything untouched', () => {
    const pair = recordedPair();
    expect(sanitizeTestCase(pair as any, { enabled: false })).toBe(pair);
  });

  it('config defaults redaction on and honours explicit opt-out', () => {
    expect(mergeConfig({}).redaction?.enabled).toBe(true);
    expect(mergeConfig({ redaction: { enabled: false } }).redaction?.enabled).toBe(false);
  });
});

describe('credential-shaped body values', () => {
  const BEARER = `Bearer ${SECRET}`;
  const BASIC = `Basic ${Buffer.from(`deb:${SECRET}`).toString('base64')}`;

  it('redacts Bearer and Basic values under any field name', () => {
    const body = sanitizeBody({
      auth: BEARER,
      authorization: BASIC,
      debug: BASIC,
      echo: { headers: [BEARER, 'text/html'], note: `bearer ${SECRET}` },
    });
    expect(body).toEqual({
      auth: REDACTED,
      authorization: REDACTED,
      debug: REDACTED,
      echo: { headers: [REDACTED, 'text/html'], note: REDACTED },
    });
  });

  it('redacts them in JSON strings, form bodies and a bare string body', () => {
    expect(sanitizeBody(JSON.stringify({ debug: BEARER }))).toBe(JSON.stringify({ debug: REDACTED }));
    const form = new URLSearchParams({ user: 'deb', debug: BEARER }).toString();
    expect(sanitizeBody(form)).toBe(`user=deb&debug=${REDACTED}`);
    expect(sanitizeBody(BEARER)).toBe(REDACTED);
  });

  it('redacts a raw token under auth and authorization, and recurses into objects', () => {
    expect(
      sanitizeBody({ auth: 'a1b2c3d4e5f6a7b8c9d0', authorization: { token: SECRET, type: 'jwt' } })
    ).toEqual({ auth: REDACTED, authorization: { token: REDACTED, type: 'jwt' } });
  });

  it('keeps ordinary values', () => {
    const body = {
      auth: 'enabled',
      authorization: 'required',
      Auth: 'client_credentials',
      mode: 'oauth2',
      scheme: 'Bearer',
      label: 'Bearer authentication',
      title: 'Bearer Authentication',
      plan: 'Basic Monthly',
      tier: 'basic plan',
      hint: `Send a Bearer token such as Bearer abc123 in the header`,
      empty: '',
      count: 3,
      none: null,
    };
    expect(sanitizeBody(body)).toEqual(body);
    expect(sanitizeBody('auth=enabled&plan=Basic+Monthly')).toBe('auth=enabled&plan=Basic+Monthly');
  });

  it('always redacts auth when it is configured as a body field', () => {
    expect(sanitizeBody({ auth: 'enabled' }, { body_fields: ['auth'] }).auth).toBe(REDACTED);
  });

  it('is stable when run twice', () => {
    const once = sanitizeBody({ auth: BEARER, debug: BASIC });
    expect(sanitizeBody(once)).toEqual(once);
  });

  it('never reaches the YAML fixture or the embedded curl', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-redaction-'));
    try {
      const id = saveTestCase(
        dir,
        {
          request: { method: 'POST', path: '/echo', headers: {}, query: {}, body: { debug: BASIC } },
          response: { status: 200, headers: {}, body: { auth: BEARER, mode: 'enabled' } },
        } as any,
        3000,
        {}
      );
      const yaml = fs.readFileSync(path.join(dir, 'tests', `${id}.yaml`), 'utf8');
      expect(yaml).not.toContain(SECRET);
      expect(yaml).not.toContain(BASIC.slice('Basic '.length));
      expect(yaml.split('curl:')[1]).toContain(REDACTED);
      expect(yaml).toContain('mode: enabled');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor on credential-shaped body values', () => {
  it('flags legacy fixtures without printing values, --fix sanitizes them, rescan is clean', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-doctor-'));
    const testsDir = path.join(dir, 'test-set-0', 'tests');
    const basic = Buffer.from(`deb:${SECRET}`).toString('base64');
    const file = path.join(testsDir, 'get-echo-1.yaml');
    const ordinary = path.join(testsDir, 'get-ok-1.yaml');
    const fixture = (body: unknown) =>
      yaml.stringify({
        id: 'get-echo-1',
        metadata: { app_port: 3000 },
        request: { method: 'GET', path: '/echo', headers: {}, query: {}, body: {} },
        response: { status: 200, headers: {}, body },
        curl: '',
      });
    try {
      fs.mkdirSync(testsDir, { recursive: true });
      fs.writeFileSync(
        file,
        fixture({ auth: `Bearer ${SECRET}`, debug: `Basic ${basic}`, seen: [`Bearer ${SECRET}`] })
      );
      fs.writeFileSync(ordinary, fixture({ auth: 'enabled', authorization: 'required' }));

      const findings = scanRecordings(dir);
      expect(findings).toEqual([
        { file, field: 'response.body.auth', kind: 'body' },
        { file, field: 'response.body.debug', kind: 'body' },
        { file, field: 'response.body.seen.0', kind: 'body' },
      ]);

      expect(migrateRecordings(dir)).toEqual([file]);
      const fixed = fs.readFileSync(file, 'utf8');
      expect(fixed).not.toContain(SECRET);
      expect(fixed).not.toContain(basic);
      expect(scanRecordings(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('persistence boundary', () => {
  it('fake secret appears nowhere in persisted YAML or generated curl', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-redaction-'));
    try {
      const id = saveTestCase(dir, recordedPair() as any, 3000, {});
      const yaml = fs.readFileSync(path.join(dir, 'tests', `${id}.yaml`), 'utf8');
      expect(yaml).not.toContain(SECRET);
      expect(yaml).toContain(REDACTED);
      // curl is embedded in the YAML; check it explicitly too
      expect(yaml.split('curl:')[1]).not.toContain(SECRET);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fake secret appears nowhere in Jest or pytest exports, even from legacy recordings', () => {
    const legacy = {
      id: 'post-api-login-1',
      metadata: { created_at: new Date().toISOString(), app_port: 3000, vantage_version: '1.0.3' },
      ...recordedPair(),
      curl: '',
    } as any;
    for (const gen of [jestGenerator, pytestGenerator]) {
      const files = gen.generate([legacy], {});
      for (const file of files) {
        expect(file.content).not.toContain(SECRET);
      }
    }
  });
});
