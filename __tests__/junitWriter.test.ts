import fs from 'fs';
import os from 'os';
import path from 'path';
import { saveJUnitReport } from '../src/engine/junitWriter.js';
import type { TestResult } from '../src/engine/replayEngine.js';

function result(overrides: Partial<TestResult>): TestResult {
  return {
    testId: 'GET-api-users',
    passed: true,
    timeTakenMs: 120,
    ...overrides,
  } as TestResult;
}

describe('saveJUnitReport', () => {
  let reportsDir: string;

  beforeEach(() => {
    reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-junit-'));
  });

  afterEach(() => {
    fs.rmSync(reportsDir, { recursive: true, force: true });
  });

  it('creates the reports directory when it does not exist yet', () => {
    const nested = path.join(reportsDir, 'deep', 'reports');
    const file = saveJUnitReport(1, [result({})], nested);
    expect(fs.existsSync(file)).toBe(true);
    expect(file).toContain(path.join('test-run-1', 'test-set-1-junit.xml'));
  });

  it('reports test and failure counts with total time in seconds', () => {
    const file = saveJUnitReport(2, [
      result({ testId: 'a', timeTakenMs: 1000 }),
      result({ testId: 'b', passed: false, failureCategory: 'BODY_CHANGED', timeTakenMs: 500 }),
    ], reportsDir);
    const xml = fs.readFileSync(file, 'utf8');
    expect(xml).toContain('name="Vantage Test Set 2"');
    expect(xml).toContain('tests="2"');
    expect(xml).toContain('failures="1"');
    expect(xml).toContain('time="1.500"');
    expect(xml).toContain('<testcase name="a" classname="VantageReplay" time="1.000">');
  });

  it('includes expected and actual status for status-code failures', () => {
    const file = saveJUnitReport(1, [
      result({ passed: false, failureCategory: 'STATUS_CODE_CHANGED', expectedStatus: 200, actualStatus: 500 }),
    ], reportsDir);
    const xml = fs.readFileSync(file, 'utf8');
    expect(xml).toContain('Failure: STATUS_CODE_CHANGED (Expected 200, got 500)');
  });

  it('escapes XML characters in failure messages and diffs', () => {
    const file = saveJUnitReport(1, [
      result({
        passed: false,
        failureCategory: 'BODY_CHANGED',
        bodyDiffs: [{ added: true, value: '<script>"x" & y</script>' } as any],
      }),
    ], reportsDir);
    const xml = fs.readFileSync(file, 'utf8');
    expect(xml).toContain('&lt;script&gt;&quot;x&quot; &amp; y&lt;/script&gt;');
    expect(xml).not.toContain('<script>');
  });

  it('writes into the latest existing test-run directory', () => {
    fs.mkdirSync(path.join(reportsDir, 'test-run-3'), { recursive: true });
    const file = saveJUnitReport(1, [result({})], reportsDir);
    expect(file).toContain(path.join('test-run-3', 'test-set-1-junit.xml'));
  });

  it('escapes XML characters in testcase names (testId)', () => {
    const file = saveJUnitReport(1, [
      result({ testId: 'GET /search?q=a&b <tag> "quoted" \'apos\'' }),
    ], reportsDir);
    const xml = fs.readFileSync(file, 'utf8');
    expect(xml).toContain(
      '<testcase name="GET /search?q=a&amp;b &lt;tag&gt; &quot;quoted&quot; &apos;apos&apos;" classname="VantageReplay"'
    );
    expect(xml).not.toContain('q=a&b');
    expect(xml).not.toContain('<tag>');
  });
});
