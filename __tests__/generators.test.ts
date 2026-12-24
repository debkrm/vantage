import { jestGenerator } from '../src/generators/jest.js';
import { pytestGenerator } from '../src/generators/pytest.js';
import type { TestCase } from '../src/engine/storage.js';

function testCase(overrides: Partial<TestCase> = {}): TestCase {
  return {
    id: 'GET-api-users',
    metadata: { created_at: '2026-12-23T10:00:00.000Z', app_port: 3001, vantage_version: '1.0.2' },
    request: { method: 'GET', path: '/api/users', headers: {}, body: null, query: {} },
    response: { status: 200, headers: { 'content-type': 'application/json' }, body: { id: 1, name: 'Deb' } },
    curl: 'curl http://localhost:3001/api/users',
    ...overrides,
  };
}

describe('jestGenerator', () => {
  it('generates a supertest suite asserting status and body', () => {
    const files = jestGenerator.generate([testCase()], {});
    expect(files).toHaveLength(1);
    expect(files[0].content).toContain("require('supertest')");
    expect(files[0].content).toContain('/api/users');
    expect(files[0].content).toContain('200');
  });

  it('masks configured noise fields instead of asserting raw values', () => {
    const tc = testCase({
      response: { status: 200, headers: {}, body: { id: 1, createdAt: '2026-12-23T10:00:00.000Z' } },
    });
    const files = jestGenerator.generate([tc], { noiseConfig: { headers: [], body_fields: ['createdAt'] } });
    expect(files[0].content).not.toContain('2026-12-23T10:00:00.000Z');
  });
});

describe('pytestGenerator', () => {
  it('generates a pytest file named after the test set with the target URL', () => {
    const files = pytestGenerator.generate([testCase()], { testSetName: 'test-set-3', targetUrl: 'http://localhost:4000' });
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('test_test_set_3.py');
    expect(files[0].content).toContain('import httpx');
    expect(files[0].content).toContain('BASE_URL = "http://localhost:4000"');
    expect(files[0].content).toContain('/api/users');
  });

  it('defaults the base URL to localhost:3000', () => {
    const files = pytestGenerator.generate([testCase()], {});
    expect(files[0].content).toContain('BASE_URL = "http://localhost:3000"');
  });
});

describe('exports of recordings with redacted response values', () => {
  const recorded = testCase({
    response: {
      status: 200,
      headers: { 'x-auth-token': 'recorded-header-secret' },
      body: { id: 1, auth: { access_token: 'recorded-secret' }, sessions: [{ token: 'recorded-secret', device: 'phone' }] },
    },
  });
  const live = (overrides: object = {}) => ({
    id: 1,
    auth: { access_token: 'live-secret-1' },
    sessions: [{ token: 'live-secret-2', device: 'phone' }],
    ...overrides,
  });

  /** Runs the generated Jest file against a stubbed app that answers with `body`. */
  async function runJestExport(tc: TestCase, body: unknown, options = {}): Promise<void> {
    const code = jestGenerator.generate([tc], options)[0].content;
    const tests: Array<() => Promise<void>> = [];
    const response = Promise.resolve({ status: 200, body });
    const stubs: Record<string, unknown> = { supertest: () => ({ get: () => response }) };
    new Function('require', 'describe', 'it', 'beforeAll', 'expect', code)(
      (name: string) => stubs[name] ?? {},
      (_name: string, fn: () => void) => fn(),
      (_name: string, fn: () => Promise<void>) => tests.push(fn),
      (fn: () => void) => fn(),
      expect
    );
    expect(tests).toHaveLength(1);
    await tests[0]();
  }

  async function failureOf(run: Promise<void>): Promise<string> {
    const error = await run.then(() => null, (err: Error) => err);
    expect(error).not.toBeNull();
    return error!.message;
  }

  it('passes the Jest export when the live response has real secrets', async () => {
    await runJestExport(recorded, live());
  });

  it('fails the Jest export on a regression elsewhere, without printing live secrets', async () => {
    const message = await failureOf(runJestExport(recorded, live({ id: 2 })));
    expect(message).toContain('"id": 2');
    expect(message).not.toContain('live-secret');

    const extraItem = live({ sessions: [
      { token: 'live-secret-2', device: 'phone' }, { token: 'live-secret-3', device: 'laptop' },
    ] });
    const extraMessage = await failureOf(runJestExport(recorded, extraItem));
    expect(extraMessage).toContain('laptop');
    expect(extraMessage).not.toContain('live-secret');
  });

  it('fails the Jest export when a redacted field disappears', async () => {
    await failureOf(runJestExport(recorded, live({ auth: {} })));
  });

  it('keeps a field asserted when only another field of the same name was redacted', async () => {
    const tc = testCase({
      response: { status: 200, headers: {}, body: { auth: 'Bearer abc123def456', settings: { auth: 'enabled' } } },
    });
    await runJestExport(tc, { auth: 'Bearer zyx987wvu654', settings: { auth: 'enabled' } });
    await failureOf(runJestExport(tc, { auth: 'Bearer zyx987wvu654', settings: { auth: 'disabled' } }));
  });

  it('still masks a redacted field that is also a noise field', async () => {
    const options = { noiseConfig: { headers: [], body_fields: ['access_token', 'id'] } };
    await runJestExport(recorded, live({ id: 7 }), options);
    const message = await failureOf(runJestExport(recorded, live({ id: 'x' }), options));
    expect(message).not.toContain('live-secret');
  });

  it('masks the live response before the pytest assertion', () => {
    const content = pytestGenerator.generate([recorded], {})[0].content;
    expect(content).toContain('def _mask_redacted(actual, expected, fields):');
    expect(content).toContain('body = _mask_redacted(response.json(), expected, ["access_token","token"])');
    expect(content).toContain('assert body == expected');
    expect(content).not.toContain('assert response.json()');
    expect(content).not.toContain('recorded-secret');
  });

  it('leaves exports without redacted response values as they were', () => {
    expect(jestGenerator.generate([testCase()], {})[0].content).not.toContain('maskRedacted');
    const pytest = pytestGenerator.generate([testCase()], {})[0].content;
    expect(pytest).not.toContain('_mask_redacted');
    expect(pytest).toContain('assert response.json() == {');
  });
});
