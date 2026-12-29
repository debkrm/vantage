import { createRequire } from 'node:module';
import path from 'node:path';

type PackageJson = {
  name: string;
  version: string;
};

function loadPackageJson(): PackageJson {
  const moduleUrl = import.meta.url as string | undefined;
  if (moduleUrl) {
    return createRequire(moduleUrl)('../package.json') as PackageJson;
  }

  // Jest's CommonJS transform does not provide import.meta.url. Tests run
  // from the package root, while the built CLI always takes the branch above.
  const packageJsonPath = path.join(process.cwd(), 'package.json');
  return createRequire(packageJsonPath)('./package.json') as PackageJson;
}

const packageJson = loadPackageJson();

export const PACKAGE_NAME = packageJson.name;
export const VANTAGE_VERSION = packageJson.version;
