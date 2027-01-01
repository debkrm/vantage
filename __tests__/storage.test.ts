import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { buildCurl, loadTestCases } from '../src/engine/storage.js';
import type { TestCase } from '../src/engine/storage.js';

function testCase(id: string, createdAt: string): TestCase {
  return {
    id,
    metadata: { created_at: createdAt, app_port: 3001, vantage_version: '1.0.2' },
    request: { method: 'GET', path: '/api/users', headers: {}, body: null, query: {} },
    response: { status: 200, headers: {}, body: { ok: true } },
    curl: 'curl http://localhost:3001/api/users',
  };
}

describe('loadTestCases', () => {
  let testSetDir: string;

  beforeEach(() => {
    testSetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-storage-'));
    fs.mkdirSync(path.join(testSetDir, 'tests'));
  });

  afterEach(() => {
    fs.rmSync(testSetDir, { recursive: true, force: true });
  });

  it('returns an empty list when the tests directory is missing', () => {
    expect(loadTestCases(path.join(testSetDir, 'nope'))).toEqual([]);
  });

  it('loads yaml test cases sorted by recorded time, not filename', () => {
    const testsDir = path.join(testSetDir, 'tests');
    fs.writeFileSync(path.join(testsDir, 'a-second.yaml'), yaml.stringify(testCase('second', '2026-12-23T10:00:05.000Z')));
    fs.writeFileSync(path.join(testsDir, 'z-first.yaml'), yaml.stringify(testCase('first', '2026-12-23T10:00:01.000Z')));
    const loaded = loadTestCases(testSetDir);
    expect(loaded.map(tc => tc.id)).toEqual(['first', 'second']);
    expect(loaded[0].response.status).toBe(200);
  });

  it('ignores non-yaml files in the tests directory', () => {
    const testsDir = path.join(testSetDir, 'tests');
    fs.writeFileSync(path.join(testsDir, 'notes.txt'), 'not a test case');
    fs.writeFileSync(path.join(testsDir, 'only.yaml'), yaml.stringify(testCase('only', '2026-12-23T10:00:01.000Z')));
    expect(loadTestCases(testSetDir).map(tc => tc.id)).toEqual(['only']);
  });
});

describe('buildCurl', () => {
  it('generates a plain GET curl command with no headers or body', () => {
    const cmd = buildCurl(
      { method: 'GET', path: '/api/health', headers: {}, body: null, query: {} },
      3001
    );
    expect(cmd).toBe('curl --request GET \\\n  --url http://localhost:3001/api/health');
  });

  it('includes JSON payload via --data for POST requests', () => {
    const cmd = buildCurl(
      {
        method: 'POST',
        path: '/api/users',
        headers: { 'content-type': 'application/json' },
        body: { name: 'ada' },
        query: {},
      },
      4000
    );
    expect(cmd).toBe(
      [
        'curl --request POST',
        '  --url http://localhost:4000/api/users',
        "  --header 'content-type: application/json'",
        `  --data '{"name":"ada"}'`,
      ].join(' \\\n')
    );
  });

  it('includes custom headers', () => {
    const cmd = buildCurl(
      {
        method: 'GET',
        path: '/api/profile',
        headers: { 'x-trace-id': 'trace-123', authorization: 'Bearer test-token' },
        body: null,
        query: {},
      },
      3001
    );
    expect(cmd).toContain("  --header 'x-trace-id: trace-123'");
    expect(cmd).toContain("  --header 'authorization: Bearer test-token'");
  });

  it('preserves query strings and skips host, connection, and content-length headers', () => {
    const cmd = buildCurl(
      {
        method: 'GET',
        path: '/api/items?limit=10&sort=asc',
        headers: {
          Host: 'localhost:3001',
          connection: 'keep-alive',
          'Content-Length': '0',
          'x-custom': 'keep-me',
        },
        body: null,
        query: { limit: '10', sort: 'asc' },
      },
      3001
    );
    expect(cmd).toContain('--url http://localhost:3001/api/items?limit=10&sort=asc');
    expect(cmd).toContain("  --header 'x-custom: keep-me'");
    expect(cmd).not.toMatch(/--header 'host:/i);
    expect(cmd).not.toMatch(/--header 'connection:/i);
    expect(cmd).not.toMatch(/--header 'content-length:/i);
  });

  it('falls back to port 3000 when port is null', () => {
    const cmd = buildCurl(
      { method: 'GET', path: '/api/ping', headers: {}, body: null, query: {} },
      null
    );
    expect(cmd).toBe('curl --request GET \\\n  --url http://localhost:3000/api/ping');
  });
});

describe('listTestSets', () => {
  let originalCwd: string;
  let tempRoot: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-list-'));
    process.chdir(tempRoot);
    jest.resetModules();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('returns an empty list when no test sets exist', async () => {
    const { listTestSets } = await import('../src/engine/storage.js');
    expect(listTestSets()).toEqual([]);
  });

  it('returns test sets sorted numerically by index with accurate yaml counts', async () => {
    const vantageDir = path.join(tempRoot, '.vantage');
    const set10 = path.join(vantageDir, 'test-set-10', 'tests');
    const set2 = path.join(vantageDir, 'test-set-2', 'tests');
    const set0 = path.join(vantageDir, 'test-set-0');
    fs.mkdirSync(set10, { recursive: true });
    fs.mkdirSync(set2, { recursive: true });
    fs.mkdirSync(set0, { recursive: true });
    fs.writeFileSync(path.join(set10, 'one.yaml'), 'id: one\n');
    fs.writeFileSync(path.join(set10, 'notes.txt'), 'ignored');
    fs.writeFileSync(path.join(set2, 'a.yaml'), 'id: a\n');
    fs.writeFileSync(path.join(set2, 'b.yaml'), 'id: b\n');

    const { listTestSets } = await import('../src/engine/storage.js');
    const sets = listTestSets();
    expect(sets.map(s => ({ index: s.index, name: path.basename(s.dir), testCount: s.testCount }))).toEqual([
      { index: 0, name: 'test-set-0', testCount: 0 },
      { index: 2, name: 'test-set-2', testCount: 2 },
      { index: 10, name: 'test-set-10', testCount: 1 },
    ]);
  });

  it('ignores non-matching directories and files', async () => {
    const vantageDir = path.join(tempRoot, '.vantage');
    fs.mkdirSync(path.join(vantageDir, 'reports'), { recursive: true });
    fs.mkdirSync(path.join(vantageDir, 'test-set-alpha'), { recursive: true });
    fs.mkdirSync(path.join(vantageDir, 'test-set-3', 'tests'), { recursive: true });
    fs.writeFileSync(path.join(vantageDir, 'test-set-1'), 'not a directory');
    fs.writeFileSync(path.join(vantageDir, 'test-set-3', 'tests', 'only.yaml'), 'id: only\n');

    const { listTestSets } = await import('../src/engine/storage.js');
    const sets = listTestSets();
    expect(sets.map(s => s.index)).toEqual([3]);
    expect(sets[0].testCount).toBe(1);
  });
});
