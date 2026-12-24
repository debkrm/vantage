import http from 'http';
import type { AddressInfo } from 'net';
import { runTest } from '../src/engine/replayEngine.js';
import type { NoiseConfig } from '../src/engine/noiseFilter.js';
import type { TestCase } from '../src/engine/storage.js';

const NO_NOISE: NoiseConfig = { headers: [], body_fields: [] };

// Headers Node adds by itself (date, connection, ...) are left out of the
// recording: runTest only compares headers that were recorded.
function testCase(response: Partial<TestCase['response']> = {}): TestCase {
  return {
    id: 'GET-api-users-1',
    metadata: { created_at: '2026-12-23T10:00:00.000Z', app_port: 3001, vantage_version: '1.1.0' },
    request: { method: 'GET', path: '/api/users/1', headers: {}, body: null, query: {} },
    response: {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-api-version': '1' },
      body: { id: 1, name: 'Deb' },
      ...response,
    },
    curl: 'curl http://localhost:3001/api/users/1',
  };
}

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    // Drop keep-alive sockets so Jest is never left waiting on them.
    server.closeAllConnections();
  });
}

describe('runTest failure categories', () => {
  let server: http.Server;
  let targetUrl: string;
  let requests: string[];
  // What the live app answers; each test changes only what it is about.
  let live: { status: number; headers: Record<string, string>; body: unknown };
  const noProxy = process.env.no_proxy;

  // axios follows HTTP_PROXY, so keep the requests to our server on this machine.
  beforeAll(() => {
    process.env.no_proxy = '127.0.0.1';
  });

  afterAll(() => {
    if (noProxy === undefined) delete process.env.no_proxy;
    else process.env.no_proxy = noProxy;
  });

  beforeEach(async () => {
    requests = [];
    live = {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-api-version': '1' },
      body: { id: 1, name: 'Deb' },
    };
    server = http.createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.writeHead(live.status, live.headers);
      res.end(JSON.stringify(live.body));
    });
    targetUrl = await listen(server);
  });

  afterEach(async () => {
    if (server.listening) await close(server);
  });

  it('passes when the live response matches the recording', async () => {
    const result = await runTest(testCase(), targetUrl, NO_NOISE);

    expect(requests).toEqual(['GET /api/users/1']);
    expect(result).toMatchObject({
      testId: 'GET-api-users-1',
      passed: true,
      expectedStatus: 200,
      actualStatus: 200,
    });
    expect(result.failureCategory).toBeUndefined();
    expect(result.bodyDiffs.some((part) => part.added || part.removed)).toBe(false);
    expect(result.headerDiffs.some((part) => part.added || part.removed)).toBe(false);
  });

  it('reports STATUS_CODE_CHANGED with the expected and actual status', async () => {
    live.status = 500;

    const result = await runTest(testCase(), targetUrl, NO_NOISE);

    expect(result).toMatchObject({
      passed: false,
      failureCategory: 'STATUS_CODE_CHANGED',
      expectedStatus: 200,
      actualStatus: 500,
    });
  });

  it('reports STATUS_CODE_CHANGED first when the body changed as well', async () => {
    live.status = 404;
    live.body = { error: 'not found' };

    const result = await runTest(testCase(), targetUrl, NO_NOISE);

    expect(result.failureCategory).toBe('STATUS_CODE_CHANGED');
    expect(result.bodyDiffs.some((part) => part.added || part.removed)).toBe(true);
  });

  it('reports BODY_CHANGED with the removed and added values', async () => {
    live.body = { id: 1, name: 'Debajyoti' };

    const result = await runTest(testCase(), targetUrl, NO_NOISE);

    expect(result).toMatchObject({
      passed: false,
      failureCategory: 'BODY_CHANGED',
      expectedStatus: 200,
      actualStatus: 200,
    });
    const removed = result.bodyDiffs.filter((part) => part.removed).map((part) => part.value).join('');
    const added = result.bodyDiffs.filter((part) => part.added).map((part) => part.value).join('');
    expect(removed).toContain('"name": "Deb"');
    expect(added).toContain('"name": "Debajyoti"');
    // The unchanged field is context, not part of the diff.
    expect(removed + added).not.toContain('"id"');
  });

  it('passes when only a configured noise field changed', async () => {
    live.body = { id: 1, name: 'Debajyoti' };

    const result = await runTest(testCase(), targetUrl, { headers: [], body_fields: ['name'] });

    expect(result.passed).toBe(true);
    expect(result.failureCategory).toBeUndefined();
  });

  it('reports HEADER_CHANGED when a recorded header has a new value', async () => {
    live.headers['x-api-version'] = '2';

    const result = await runTest(testCase(), targetUrl, NO_NOISE);

    expect(result).toMatchObject({ passed: false, failureCategory: 'HEADER_CHANGED' });
    const removed = result.headerDiffs.filter((part) => part.removed).map((part) => part.value).join('');
    const added = result.headerDiffs.filter((part) => part.added).map((part) => part.value).join('');
    expect(removed).toContain('"x-api-version": "1"');
    expect(added).toContain('"x-api-version": "2"');
  });

  it('reports CONNECTION_ERROR when nothing listens on the target port', async () => {
    // The port was just in use by our own server, so it is known to be closed now.
    await close(server);

    const result = await runTest(testCase(), targetUrl, NO_NOISE);

    expect(requests).toEqual([]);
    expect(result).toMatchObject({
      passed: false,
      failureCategory: 'CONNECTION_ERROR',
      expectedStatus: 200,
      actualStatus: 0,
    });
    expect(result.bodyDiffs).toHaveLength(1);
    expect(result.bodyDiffs[0].value).toContain('ECONNREFUSED');
  });
});
