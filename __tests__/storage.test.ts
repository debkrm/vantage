import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { loadTestCases } from '../src/engine/storage.js';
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
