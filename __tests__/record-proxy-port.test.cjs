const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Records one request through the reverse proxy (--proxy) and returns the saved YAML.
function recordThroughProxy() {
  const repo = path.join(__dirname, '..');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-proxy-'));
  const recordServer = path.join(repo, 'src', 'engine', 'recordServer.ts');
  const script = `
    import http from 'node:http';
    import fs from 'node:fs';
    import path from 'node:path';
    import { startRecordServer } from ${JSON.stringify(recordServer)};

    const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    const upstream = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    const appPort = await listen(upstream);
    const probe = http.createServer();
    const recordPort = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));

    const testSetDir = path.join(process.cwd(), 'test-set-1');
    // 3000 is the config default the UI passes in.
    const server = startRecordServer(recordPort, testSetDir, 3000, appPort, () => {});
    await new Promise((resolve) => server.once('listening', resolve));
    const res = await fetch('http://127.0.0.1:' + recordPort + '/api/todos');
    await res.text();
    server.close();
    upstream.close();

    const testsDir = path.join(testSetDir, 'tests');
    const [file] = fs.readdirSync(testsDir);
    process.stdout.write(JSON.stringify({ appPort, yaml: fs.readFileSync(path.join(testsDir, file), 'utf8') }));
  `;
  try {
    const out = execFileSync(
      process.execPath,
      ['--import', require.resolve('tsx'), '--input-type=module', '-e', script],
      { cwd, timeout: 30000 },
    );
    return JSON.parse(out.toString());
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

test('reverse-proxy recordings store the proxied app port in metadata and curl', () => {
  const { appPort, yaml } = recordThroughProxy();
  expect(yaml).toContain(`app_port: ${appPort}`);
  expect(yaml).toContain(`http://localhost:${appPort}/api/todos`);
  expect(yaml).not.toContain('app_port: 3000');
});
