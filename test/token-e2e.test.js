'use strict';
// End-to-end: --require-token on loopback, first-visit cookie + redirect, and the stricter /api/shutdown gate.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setup } = require('./helpers');

const ctx = setup();
const ROOT = path.join(__dirname, '..');

function start(extraArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--port', '0', '--dir', ctx.dir, ...extraArgs], {
      env: { ...process.env, OLLAMA_STUDIO_HOME: ctx.home }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('server did not start in time:\n' + out)); }, 20000);
    const onData = (d) => {
      out += d.toString();
      const m = out.match(/url: http:\/\/[^:]+:(\d+)(?:\/\?token=(\S+))?/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]), token: m[2] || '' }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code}):\n${out}`)); });
  });
}

test('--require-token: API needs the token, first page visit sets the cookie and strips the token from the URL', async (t) => {
  const { child, port, token } = await start(['--require-token']);
  t.after(() => child.kill('SIGKILL'));
  assert.ok(token.length >= 24, 'the startup URL carries the token');
  const base = `http://127.0.0.1:${port}`;

  assert.equal((await fetch(base + '/api/state')).status, 401);
  assert.equal((await fetch(base + '/api/state?token=' + token)).status, 401);                       // ?token= is for the first page visit only
  assert.equal((await fetch(base + '/api/state', { headers: { authorization: 'Bearer ' + token } })).status, 200);

  const first = await fetch(base + '/?token=' + token, { redirect: 'manual' });
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), '/');
  const cookie = (first.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^studio_token=/);
  const page = await fetch(base + '/', { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.equal((await fetch(base + '/api/state', { headers: { cookie } })).status, 200);

  // token-authenticated clients may stop the server; verified last because it ends the process
  const bye = await fetch(base + '/api/shutdown', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(bye.status, 200);
});

test('default loopback mode: /api/shutdown refuses a header-less local client (curl-like) but not the UI', async (t) => {
  const { child, port } = await start([]);
  t.after(() => child.kill('SIGKILL'));
  const base = `http://127.0.0.1:${port}`;
  const denied = await fetch(base + '/api/shutdown', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(denied.status, 403);
  assert.equal((await fetch(base + '/api/state')).status, 200);                                       // still alive
  const ok = await fetch(base + '/api/shutdown', { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-client': 'web' }, body: '{}' });
  assert.equal(ok.status, 200);
});
