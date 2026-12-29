import fs from 'fs';
import path from 'path';
import { PACKAGE_NAME, VANTAGE_VERSION } from '../src/version';

test('shared version constants match package.json', () => {
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
  );

  expect(PACKAGE_NAME).toBe(packageJson.name);
  expect(VANTAGE_VERSION).toBe(packageJson.version);
});
