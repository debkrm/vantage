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
