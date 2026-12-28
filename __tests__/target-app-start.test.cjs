const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const cli = path.join(__dirname, '..', 'src', 'cli.tsx');
const node = JSON.stringify(process.execPath);
const FIXTURE = `
id: get-health-1
metadata: { created_at: '2026-01-01T00:00:00.000Z', app_port: 3000, vantage_version: 1.0.0 }
request: { method: GET, path: /health, headers: {} }
response: { status: 200, headers: {}, body: { ok: true } }
`;

let cwd;
let child;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-start-'));
  const testsDir = path.join(cwd, '.vantage', 'test-set-0', 'tests');
  fs.mkdirSync(testsDir, { recursive: true });
  fs.writeFileSync(path.join(testsDir, 'get-health-1.yaml'), FIXTURE);
});

afterEach(() => {
  if (child.exitCode === null) child.kill('SIGKILL');
  fs.rmSync(cwd, { recursive: true, force: true });
});

const listen = (server, port = 0) =>
  new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', () => resolve(server.address().port)));

const close = server => new Promise(resolve => server.close(resolve));

async function freePort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
}

// Runs the CLI until it exits, or stops it after 12 seconds: then `code` is null.
function vantage(args) {
  child = spawn(process.execPath, ['--import', require.resolve('tsx'), cli, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const stop = setTimeout(() => child.kill('SIGKILL'), 12000);
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  // Not 'close': a process that the app left behind can hold the pipes open.
  return new Promise(resolve => child.on('exit', code => {
    clearTimeout(stop);
    setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, output });
    }, 200);
  }));
}

const expectFriendly = output => expect(output).not.toMatch(/\n\s+at .+:\d+/);

test('record exits at once when the command exits before the app is ready', async () => {
  const command = `${node} -e "console.error('no config'); process.exit(3)"`;
  const { code, output } = await vantage(['record', '-c', command, '--port', String(await freePort()), '--proxy', String(await freePort())]);

  expect(output).toContain(`[ERROR] Target app exited with code 3 before becoming ready: "${command}"`);
  expect(output).toContain('no config');
  expectFriendly(output);
  expect(code).toBe(1);
}, 20000);

test('record says that the port of the app was taken', async () => {
  const other = net.createServer();
  const port = await listen(other);
  const { code, output } = await vantage(['record', '-c', `${node} -e "process.exit(1)"`, '--port', String(await freePort()), '--proxy', String(port)]);
  await close(other);

  expect(output).toContain('Target app exited with code 1 before becoming ready');
  expect(output).toContain(`already listening at http://localhost:${port}`);
  expect(code).toBe(1);
}, 20000);

test('record names the port when the record port is in use', async () => {
  const other = net.createServer();
  const port = await listen(other);
  const { code, output } = await vantage(['record', '--port', String(port), '--proxy', '3000']);
  await close(other);

  expect(output).toContain(`Port ${port} is already in use`);
  expect(output).toContain('--port');
  expectFriendly(output);
  expect(code).toBe(1);
}, 20000);

test('record goes on when the app stops after it was ready', async () => {
  const app = path.join(cwd, 'app.cjs');
  fs.writeFileSync(app, `require('http').createServer((req, res) => { res.end('{}'); setTimeout(() => process.exit(5), 1500); }).listen(+process.argv[2], () => console.log('app is up'));`);
  const [recordPort, appPort] = [await freePort(), await freePort()];
  const recorded = vantage(['record', '-c', `${node} ${JSON.stringify(app)} ${appPort}`, '--port', String(recordPort), '--proxy', String(appPort)]);
  await vantageReady(recordPort);
  // The app stops 1.5 s after its first answer: record looks for it every 250 ms, and has to find it before.
  await new Promise(resolve => setTimeout(resolve, 2500));

  expect(child.exitCode).toBeNull();
  child.kill('SIGINT');
  expect((await recorded).output).not.toContain('Target app exited');
}, 20000);

test.each([
  ['record_port of the config', false],
  ['--port, over record_port', true],
])('record listens on %s, and gets what the middleware of the app records', async (_name, withFlag) => {
  const [port, other, appPort] = [await freePort(), await freePort(), await freePort()];
  fs.writeFileSync(path.join(cwd, '.vantage', 'vantage.config.yaml'), `app_port: ${appPort}\nrecord_port: ${withFlag ? other : port}\n`);
  const url = file => JSON.stringify(pathToFileURL(file).href);
  const app = path.join(cwd, 'app.mjs');
  fs.writeFileSync(app, `
    import express from ${url(require.resolve('express'))};
    import { vantageMiddleware } from ${url(path.join(__dirname, '..', 'src', 'sdk', 'express.ts'))};
    express().use(vantageMiddleware).get('/hello', (req, res) => { res.json({ ok: true }); }).listen(${appPort});
  `);
  const command = `${node} --import ${url(require.resolve('tsx'))} ${JSON.stringify(app)}`;
  const recorded = vantage(['record', '-c', command, ...(withFlag ? ['--port', String(port)] : [])]);
  const status = url => fetch(url).then(res => res.status, () => undefined);

  expect(await eventually(() => status(`http://127.0.0.1:${port}/`))).toBe(404);
  expect(await eventually(() => status(`http://127.0.0.1:${appPort}/hello`))).toBe(200);
  const testsDir = path.join(cwd, '.vantage', 'test-set-1', 'tests');
  expect(await eventually(() => fs.existsSync(testsDir) && fs.readdirSync(testsDir)[0])).toBe('get-hello-1.yaml');
  child.kill('SIGINT');
  await recorded;
}, 20000);

test.each([['with --ci', ['--ci']], ['without --ci', []]])('test %s exits at once when the command exits before the app is ready', async (_name, flags) => {
  const command = `${node} -e "process.exit(3)"`;
  const { code, output } = await vantage(['test', ...flags, '-c', command, '--delay', '60', '--target', `http://127.0.0.1:${await freePort()}`]);

  expect(output).toContain(`[ERROR] Target app exited with code 3 before becoming ready: "${command}"`);
  expect(output).not.toContain('All Tests Passed');
  expectFriendly(output);
  expect(code).toBe(1);
}, 20000);

test('test --ci fails when the run ends before the first test', async () => {
  fs.writeFileSync(path.join(cwd, '.vantage', 'vantage.config.yaml'), `scripts:\n  pre_test: 'exit 4'\n`);
  const { code, output } = await vantage(['test', '--ci']);

  expect(output).toContain('[ERROR] Command failed: exit 4');
  expect(output).not.toContain('All Tests Passed');
  expect(code).toBe(1);
}, 20000);

test.each([
  ['the newest test set is empty', () => fs.mkdirSync(path.join(cwd, '.vantage', 'test-set-1', 'tests'), { recursive: true }), [], 'No test cases in test-set-1.'],
  ['there is no test set', () => fs.rmSync(path.join(cwd, '.vantage'), { recursive: true }), [], 'No test sets found. Run "vantage record" first.'],
  ['the test set does not exist', () => {}, ['--test-set', 'test-set-7'], 'Test set "test-set-7" not found.'],
  ['a replay secret is missing', () => {
    fs.writeFileSync(path.join(cwd, '.vantage', 'vantage.config.yaml'), 'replay: { secrets: { headers.authorization: VANTAGE_NO_SUCH_SECRET } }\n');
    fs.writeFileSync(path.join(cwd, '.vantage', 'test-set-0', 'tests', 'get-health-1.yaml'), FIXTURE.replace('headers: {}', 'headers: { authorization: __VANTAGE_REDACTED__ }'));
  }, [], 'VANTAGE_NO_SUCH_SECRET'],
])('test --ci says why and fails when %s', async (_name, prepare, flags, reason) => {
  prepare();
  const { code, output } = await vantage(['test', '--ci', ...flags]);

  expect(output).toContain('[ERROR]');
  expect(output).toContain(reason);
  expectFriendly(output);
  expect(code).toBe(1);
}, 20000);

test.each([
  ['record', []],
  ['test', ['--ci']],
  ['doctor', ['--check-recordings']],
])('%s %j stops at a config with a wrong key', async (command, flags) => {
  fs.writeFileSync(path.join(cwd, '.vantage', 'vantage.config.yaml'), 'redaction: { body_field: [otp] }\n');
  const { code, output } = await vantage([command, ...flags]);

  expect(output).toContain('[ERROR] Invalid .vantage/vantage.config.yaml:\n  - redaction.body_field: unknown key');
  expectFriendly(output);
  expect(code).toBe(1);
  expect(fs.readdirSync(path.join(cwd, '.vantage')).sort()).toEqual(['test-set-0', 'vantage.config.yaml']);
}, 20000);

test('test names the URL and the command when the app never answers', async () => {
  const url = `http://127.0.0.1:${await freePort()}`;
  const command = `${node} -e "setTimeout(() => {}, 30000)"`;
  const { code, output } = await vantage(['test', '--ci', '-c', command, '--delay', '1', '--target', url]);

  expect(output).toContain(`[ERROR] Target app did not become ready at ${url} within 1s: "${command}"`);
  expect(output).not.toContain('All Tests Passed');
  expect(code).toBe(1);
}, 20000);

test('test accepts a command that starts the app in the background and exits with 0', async () => {
  const app = path.join(cwd, 'app.cjs');
  fs.writeFileSync(app, `require('http').createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); }).listen(+process.argv[2]); setTimeout(() => process.exit(), 15000);`);
  const start = path.join(cwd, 'start.cjs');
  fs.writeFileSync(start, `require('child_process').spawn(process.execPath, [${JSON.stringify(app)}, process.argv[2]], { detached: true, stdio: 'ignore' }).unref();`);
  const port = await freePort();
  const { code, output } = await vantage(['test', '--ci', '-c', `${node} ${JSON.stringify(start)} ${port}`, '--delay', '2', '--target', `http://127.0.0.1:${port}`]);

  expect(output).toContain('1 passed, 0 failed');
  expect(code).toBe(0);
}, 20000);

// Asks again until there is an answer, for 5 seconds.
async function eventually(ask) {
  for (let tries = 0; ; tries++) {
    const answer = await ask();
    if (answer || tries === 50) return answer;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

// Sends requests through the record server until the app answers one.
async function vantageReady(recordPort) {
  for (;;) {
    const res = await fetch(`http://127.0.0.1:${recordPort}/health`).catch(() => undefined);
    if (res?.ok) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
