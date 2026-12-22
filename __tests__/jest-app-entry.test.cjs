const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('Jest export resolves --app-entry from the invoking directory', () => {
  const cwd = path.join(__dirname, '..');
  const out = fs.mkdtempSync(path.join(cwd, 'vantage-export-'));
  const suite = path.join(out, 'test-set-3.test.cjs');
  try {
    execFileSync(process.execPath, [
      '--import', 'tsx', 'src/cli.tsx', 'export', '--format', 'jest',
      '--test-set', 'test-set-3', '--app-entry', './sample-app/app.ts', '--out', out,
    ], { cwd, timeout: 30000 });
    // Exercise the generated require() in the real suite against the sample app.
    execFileSync(process.execPath, [
      require.resolve('jest/bin/jest'), '--runInBand', '--runTestsByPath', suite,
    ], { cwd, timeout: 30000, stdio: 'pipe' });
  } finally {
    fs.rmSync(suite, { force: true });
    fs.rmdirSync(out);
  }
});
