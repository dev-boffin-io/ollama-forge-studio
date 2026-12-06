'use strict';
// Frontend UI smoke tests: serve the real UI, verify shell HTML and local assets load.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setup } = require('./helpers');

const ctx = setup();
const ROOT = path.join(__dirname, '..');

function start() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--port', '0', '--dir', ctx.dir], {
      env: { ...process.env, OLLAMA_STUDIO_HOME: ctx.home }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('server did not start in time:\n' + out)); }, 20000);
    const onData = (d) => {
      out += d.toString();
      const m = out.match(/url: (http:\/\/[^:\s]+:(\d+)\S*)/);
      if (m) { clearTimeout(timer); resolve({ child, base: m[1].replace(/\/\?token=.*/, ''), port: Number(m[2]) }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code}):\n${out}`)); });
  });
}

test('UI smoke: index serves shell and local assets', async (t) => {
  const { child, base } = await start();
  t.after(() => child.kill('SIGKILL'));

  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const id of ['messages', 'chatForm', 'prompt', 'send', 'fleetView', 'memoryView', 'sessionList', 'terminalPanel']) {
    assert.match(html, new RegExp(`id=["']${id}["']`), `missing #${id}`);
  }
  assert.match(html, /Ollama Forge Studio/);

  const assetRefs = [...html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
    .map((m) => m[1])
    .filter((u) => u && !/^(?:https?:|data:|#)/.test(u));
  assert.ok(assetRefs.length > 3, 'expected local assets');
  for (const ref of assetRefs) {
    const url = new URL(ref, base + '/').toString();
    const r = await fetch(url);
    assert.equal(r.status, 200, `asset not served: ${ref}`);
    // drain small body
    await r.arrayBuffer();
  }

  const state = await (await fetch(base + '/api/state')).json();
  assert.equal(state.workDir, ctx.dir);
  assert.equal(typeof (state.version || state.node || ''), 'string');
});
