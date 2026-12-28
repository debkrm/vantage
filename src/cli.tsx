#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { PassThrough } from 'stream';
import { createRequire } from 'node:module';
import { App } from './ui/App.js';

const args = process.argv.slice(2);
const command = args[0];

function parseFlag(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function printUsage() {
  console.log(`
  Vantage — API Test Generation & Replay

  Usage:
    vantage record  [--port 6789]                                Start recording
    vantage test    [--target http://localhost:3000] [--delay 5]  Replay tests
    vantage list                                                  List test sets
    vantage doctor --check-recordings [--fix]                     Scan fixtures for raw secrets
    vantage export  [--format jest|pytest] [--app-entry ./src/app] [--test-set test-set-0] [--out ./tests/]
                                                                  Generate test code

  Options:
    --version, -v Print the installed Vantage CLI version
    --port        Record server port (default: from config or 6789)
    --target      Target app URL for replay (default: http://localhost:3000)
    --delay       Seconds to wait before replaying (default: 0)
    --ci          Run tests in CI mode (plain text output, JUnit XML, exits 1 on failure)
    --watch       Run tests in watch mode (auto-re-run on file changes)
    --format      Export format: jest or pytest
    --app-entry   App module path from the current directory (Jest only)
    --test-set    Which test set to replay/export (default: latest)
    --out         Output directory for generated tests
    --command, -c Command to start target app automatically (e.g. "npm start")
    --proxy       Enable reverse proxy mode for non-Node backends (e.g. 5000)
    --check-recordings  With doctor: scan .vantage fixtures for likely raw secrets (values never printed)
    --fix         With doctor: rewrite flagged fixtures through the recording sanitizer

  Examples:
    vantage record -c "python main.py" --proxy 5000
    vantage test -c "npm run dev:sample" --delay 3
    vantage list
    vantage export --format jest --app-entry ./src/app
`);
}

if (!command || command === '--help' || command === '-h') {
  printUsage();
  process.exit(0);
}

if (command === '--version' || command === '-v') {
  const { name, version } = createRequire(import.meta.url)('../package.json');
  console.log(`${name} ${version}`);
  process.exit(0);
}

if (command === 'doctor') {
  // Plain-text command, no Ink: scan fixtures for raw secrets left by
  // pre-redaction recordings. Reports file + field only, never values.
  const [{ scanRecordings, migrateRecordings }, { mergeConfig, parseConfig }, { exitWithError }, fs, path] =
    await Promise.all([
      import('./engine/doctor.js'),
      import('./engine/config.js'),
      import('./engine/targetApp.js'),
      import('fs'),
      import('path'),
    ]);
  const vantageDir = path.join(process.cwd(), '.vantage');
  const configPath = path.join(vantageDir, 'vantage.config.yaml');
  let config = mergeConfig({});
  try {
    if (fs.existsSync(configPath)) config = parseConfig(fs.readFileSync(configPath, 'utf8'));
  } catch (e: any) {
    exitWithError(e);
  }
  const fix = args.includes('--fix');
  if (fix) {
    const migrated = migrateRecordings(vantageDir, config.redaction);
    for (const file of migrated) {
      console.log(`Sanitized: ${path.relative(process.cwd(), file)}`);
    }
    console.log(
      migrated.length > 0
        ? 'Fixtures rewritten with placeholders. Sanitizing does not un-leak a secret: ' +
          'if any of these credentials were ever committed or shared, rotate them.'
        : 'No fixtures needed sanitizing.'
    );
  }
  const findings = scanRecordings(vantageDir, config.redaction);
  if (findings.length === 0) {
    console.log('No likely raw secrets found in .vantage fixtures.');
    console.log(
      'Note: this is a heuristic scan of known credential locations. ' +
      'A clean scan is not proof that a fixture contains no credentials — ' +
      'review recordings before committing them.'
    );
    process.exit(0);
  }
  console.error(`Found ${findings.length} likely raw secret(s) / unscanned fixture(s) in recordings (values not shown):`);
  for (const f of findings) {
    console.error(`  ${path.relative(process.cwd(), f.file)}  ${f.field}`);
  }
  console.error(
    'Run `vantage doctor --check-recordings --fix` to rewrite fixtures with placeholders. ' +
    'If any credential was committed or shared, rotate it — sanitizing does not un-leak it.'
  );
  process.exit(1);
}

const validCommands = ['record', 'test', 'list', 'export'];
if (!validCommands.includes(command)) {
  console.error(`Unknown command: "${command}"\n`);
  printUsage();
  process.exit(1);
}

const targetUrl = parseFlag('--target') || undefined;
const recordPort = parseFlag('--port') ? parseInt(parseFlag('--port')!, 10) : undefined;
const delay = parseInt(parseFlag('--delay') || '0', 10);
const testSet = parseFlag('--test-set') || undefined;
const exportFormat = parseFlag('--format') as 'jest' | 'pytest' | undefined;
const appEntry = parseFlag('--app-entry') || undefined;
const proxyPort = parseFlag('--proxy') ? parseInt(parseFlag('--proxy')!, 10) : undefined;
const outDir = parseFlag('--out') || undefined;
const appCommand = parseFlag('-c') || parseFlag('--command') || undefined;
const ciMode = args.includes('--ci');
const watchMode = args.includes('--watch');

// When stdin is not a TTY (e.g. piped or background execution) OR in CI mode,
// provide a dummy stream so Ink doesn't crash trying to enable raw mode.
const renderOptions = (!process.stdin.isTTY || ciMode)
  ? { stdin: new PassThrough() as unknown as NodeJS.ReadStream }
  : {};

render(
  <App
    mode={command as 'record' | 'test' | 'list' | 'export'}
    targetUrl={targetUrl}
    recordPort={recordPort}
    delay={delay}
    testSet={testSet}
    exportFormat={exportFormat}
    appEntry={appEntry}
    outDir={outDir}
    appCommand={appCommand}
    proxyPort={proxyPort}
    ciMode={ciMode}
    watchMode={watchMode}
  />,
  renderOptions
);
