const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { name, version } = require('../package.json');

test.each(['--version', '-v'])('%s prints the installed package version', flag => {
  const output = execFileSync(process.execPath, [
    '--import', 'tsx', path.join(__dirname, '..', 'src', 'cli.tsx'), flag,
  ], { cwd: __dirname, encoding: 'utf8' });

  expect(output.trimEnd()).toBe(`${name} ${version}`);
});
