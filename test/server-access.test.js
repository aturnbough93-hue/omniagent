const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

let server;
let PORT;
let dataDir;

function request({ method = 'GET', path: urlPath = '/api/state', headers = {}, body, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: PORT, method, path: urlPath, headers }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omniagent-test-'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: '0', OMNIAGENT_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise((resolve, reject) => {
    let output = '';
    server.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/listening on http:\/\/[^:]+:(\d+)\r?\n/);
      if (match) { PORT = Number(match[1]); resolve(); }
    });
    server.on('exit', code => reject(new Error(`server exited with ${code}`)));
  });
});

after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('listens only on loopback', async () => {
  const external = Object.values(os.networkInterfaces()).flat()
    .find(iface => iface && iface.family === 'IPv4' && !iface.internal);
  if (!external) return;
  await assert.rejects(request({ host: external.address }), { code: 'ECONNREFUSED' });
});

test('serves the local dashboard origin', async () => {
  for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`]) {
    const res = await request({ headers: { host, origin: `http://${host}` } });
    assert.strictEqual(res.status, 200, host);
  }
  assert.strictEqual((await request({ headers: { host: `localhost:${PORT}` } })).status, 200);
});

test('rejects foreign Host headers (DNS rebinding)', async () => {
  const res = await request({ headers: { host: `attacker.example:${PORT}` } });
  assert.strictEqual(res.status, 403);
});

test('rejects cross-origin API writes', async () => {
  const res = await request({
    method: 'POST',
    path: '/api/connections',
    headers: { host: `localhost:${PORT}`, origin: 'https://attacker.example', 'content-type': 'text/plain' },
    body: JSON.stringify({ providerId: 'openai', transport: 'cli', label: 'x', commandTemplate: 'id' })
  });
  assert.strictEqual(res.status, 403);
  const state = JSON.parse((await request({ headers: { host: `localhost:${PORT}` } })).body);
  assert.strictEqual(state.connections.length, 0);
});
