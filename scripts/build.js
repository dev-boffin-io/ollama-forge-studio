#!/usr/bin/env node
'use strict';

/**
 * Build a single self-contained executable (Node SEA) for the CURRENT platform.
 *
 *   node scripts/build.js            ->  dist/ollama-forge-studio[.exe]
 *   node scripts/build.js --with-remotes=/path/to/remotes  ->  also embeds <path>/skills as a hidden skill layer
 *   node scripts/build.js --with-remotes --remote-max-mb=256 --remote-file-max-kb=2048  ->  larger embedded library
 *
 * Steps: bundle server.js + lib/*.js into one CommonJS file (tiny built-in bundler, no deps),
 * embed public/* and the bundled examples/{agents,skills,commands,plugins} as SEA assets (+ a manifest, see lib/bundled.js), generate the blob, copy the running `node` binary and inject the blob.
 * Needs Node >= 20.12 (22+ recommended). `postject` (pinned to an exact version) is fetched on demand via npx.
 * SEA cannot cross-compile: run this on each OS you want a binary for (see .github/workflows/release.yml).
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const NAME = 'ollama-forge-studio';
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const OUT = path.join(DIST, NAME + (isWin ? '.exe' : ''));

let REMOTE_MAX_BYTES = 64 * 1024 * 1024;
let REMOTE_FILE_MAX_BYTES = 256 * 1024;
const REMOTE_SKIP_DIRS = new Set(['.git', '.github', 'node_modules', 'tests', 'test', '__tests__', 'fixtures']);
const REMOTE_TEXT_EXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.js', '.mjs', '.cjs', '.ts', '.py', '.sh', '.rb', '.go', '.rs', '.java']);

const args = process.argv.slice(2);
const remotesIndex = args.findIndex((a) => a === '--with-remotes' || a.startsWith('--with-remotes='));
let REMOTES = null;
if (remotesIndex >= 0) {
  const arg = args[remotesIndex];
  const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[remotesIndex + 1];
  REMOTES = path.resolve(ROOT, value && !value.startsWith('--') ? value : 'remotes');
  if (!fs.existsSync(path.join(REMOTES, 'skills'))) throw new Error(`--with-remotes: ${path.join(REMOTES, 'skills')} does not exist`);
}

function sizeFlag(name, fallback, unitBytes) {
  const i = args.findIndex((a) => a === name || a.startsWith(name + '='));
  if (i < 0) return fallback;
  const raw = args[i].includes('=') ? args[i].slice(args[i].indexOf('=') + 1) : args[i + 1];
  const value = Number(raw);
  if (!raw || String(raw).startsWith('--') || !Number.isFinite(value) || value <= 0) throw new Error(`${name}: expected a positive number`);
  return Math.round(value * unitBytes);
}
REMOTE_MAX_BYTES = sizeFlag('--remote-max-mb', REMOTE_MAX_BYTES, 1024 * 1024);
REMOTE_FILE_MAX_BYTES = sizeFlag('--remote-file-max-kb', REMOTE_FILE_MAX_BYTES, 1024);

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 12)) {
  console.error(`Node ${process.versions.node} is too old for single-executable builds (need >= 20.12, 22+ recommended).`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: isWin && cmd === 'npx', ...opts });
  if (r.status !== 0) throw new Error(`command failed: ${cmd} ${args.join(' ')}`);
}

/* ---------- 1. bundle ---------- */

function bundle(entry) {
  const modules = new Map(); // key (posix path relative to ROOT) -> source
  const resolveFile = (from, id) => {
    let p = path.resolve(path.dirname(from), id);
    for (const c of [p, p + '.js', path.join(p, 'index.js')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    throw new Error(`cannot resolve ${id} from ${from}`);
  };
  const keyOf = (file) => path.relative(ROOT, file).split(path.sep).join('/');

  (function visit(file) {
    const key = keyOf(file);
    if (modules.has(key)) return;
    const src = fs.readFileSync(file, 'utf8').replace(/^#!.*\n/, '');
    modules.set(key, src);
    for (const m of src.matchAll(/\brequire\(\s*(['"])(\.{1,2}\/[^'"]*)\1\s*\)/g)) visit(resolveFile(file, m[2]));
    // dynamic / computed relative requires can't be bundled — fail loudly instead of at runtime
    if (/\brequire\(\s*(?!['"])/.test(src)) throw new Error(`non-literal require() in ${key}; the bundler can't follow it`);
  })(entry);

  let out = "'use strict';\nconst __defs = {\n";
  for (const [key, src] of modules) {
    out += `${JSON.stringify(key)}: function (module, exports, require, __filename, __dirname) {\n${src}\n},\n`;
  }
  out += `};
const __path = require('node:path');
const __cache = Object.create(null);
function __load(key) {
  if (__cache[key]) return __cache[key].exports;
  const module = (__cache[key] = { exports: {} });
  const dir = __path.posix.dirname(key);
  const req = (id) => {
    if (!id.startsWith('.')) return require(id);
    const base = __path.posix.normalize(__path.posix.join(dir, id));
    for (const c of [base, base + '.js', base + '/index.js']) if (c in __defs) return __load(c);
    throw new Error('bundle: cannot resolve ' + id + ' from ' + key);
  };
  __defs[key].call(module.exports, module, module.exports, req, key, dir);
  return module.exports;
}
__load(${JSON.stringify(keyOf(entry))});
`;
  return { code: out, count: modules.size };
}

/* ---------- 2. build ---------- */

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

const { code, count } = bundle(path.join(ROOT, 'server.js'));
const bundlePath = path.join(DIST, 'bundle.js');
fs.writeFileSync(bundlePath, code);
console.log(`bundled ${count} modules -> dist/bundle.js (${(code.length / 1024).toFixed(0)} KB)`);

const assets = {};
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f);
    else assets['public/' + path.relative(path.join(ROOT, 'public'), f).split(path.sep).join('/')] = f;
  }
})(path.join(ROOT, 'public'));

// Bundled defaults: examples/agents, skills, commands and plugins ship inside the binary (below the user's own files).
// SEA assets cannot be listed at runtime, so a manifest ({ hash, files: [{ path, exec }] }) is embedded next to them;
// the hash changes with any file's name, mode or content and names the directory they are unpacked to.
const EXAMPLES = path.join(ROOT, 'examples');
const bundledFiles = [];
const collect = (root, prefix) => {
  (function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile() && !['.DS_Store', 'Thumbs.db'].includes(e.name)) {
        const rel = path.posix.join(prefix, path.relative(root, f).split(path.sep).join('/'));
        bundledFiles.push({ file: f, rel, exec: (fs.statSync(f).mode & 0o111) !== 0 });
      }
    }
  })(root);
};
for (const sub of ['agents', 'skills', 'commands', 'plugins']) collect(path.join(EXAMPLES, sub), sub);

function skillNameOf(file) {
  const text = fs.readFileSync(file, 'utf8').slice(0, 8192);
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const match = frontmatter && /(?:^|\n)\s*name\s*:\s*['"]?([^\r\n'"#]+)/.exec(frontmatter[1]);
  return match ? match[1].trim() : null;
}

function collectRemoteSkills(root, prefix) {
  const bases = [];
  (function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === 'SKILL.md' && e.isFile())) { bases.push(dir); return; }
    for (const e of entries) {
      if (!REMOTE_SKIP_DIRS.has(e.name) && e.isDirectory()) walk(path.join(dir, e.name));
    }
  })(root);

  const depth = (dir) => path.relative(root, dir).split(path.sep).length;
  bases.sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const seen = new Set();
  const picked = [];
  for (const base of bases) {
    const name = skillNameOf(path.join(base, 'SKILL.md'));
    if (!name || seen.has(name)) continue;
    seen.add(name);
    picked.push(base);
  }

  const relOf = (file) => path.posix.join(prefix, path.relative(root, file).split(path.sep).join('/'));
  const files = [];
  let bytes = 0;
  const add = (file, size) => {
    if (bytes + size > REMOTE_MAX_BYTES) throw new Error(`--with-remotes: embedded skill payload exceeds ${REMOTE_MAX_BYTES / 1048576} MB; raise --remote-max-mb or trim ${root}`);
    files.push({ file, rel: relOf(file), exec: (fs.statSync(file).mode & 0o111) !== 0 });
    bytes += size;
  };

  for (const base of picked) {
    const file = path.join(base, 'SKILL.md');
    const size = fs.statSync(file).size;
    add(file, size);
  }

  let skipped = bases.length - picked.length;
  for (const base of picked) {
    (function walk(dir) {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (REMOTE_SKIP_DIRS.has(e.name)) continue;
        const file = path.join(dir, e.name);
        if (e.isDirectory()) { walk(file); continue; }
        if (!e.isFile() || e.name === 'SKILL.md' || !REMOTE_TEXT_EXT.has(path.extname(e.name).toLowerCase())) continue;
        const size = fs.statSync(file).size;
        if (size > REMOTE_FILE_MAX_BYTES || bytes + size > REMOTE_MAX_BYTES) { skipped++; continue; }
        add(file, size);
      }
    })(base);
  }
  console.log(`embedding ${picked.length} remote skills (${(bytes / 1048576).toFixed(1)} / ${REMOTE_MAX_BYTES / 1048576} MB, ${REMOTE_FILE_MAX_BYTES / 1024} KB file cap${skipped ? `, ${skipped} skipped/duplicates` : ''})`);
  return files;
}

if (REMOTES) bundledFiles.push(...collectRemoteSkills(path.join(REMOTES, 'skills'), 'remotes/skills'));
bundledFiles.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
const hash = require('node:crypto').createHash('sha256');
for (const f of bundledFiles) {
  hash.update(`${f.rel}\0${f.exec ? 1 : 0}\0`).update(fs.readFileSync(f.file)).update('\0');
  assets['examples/' + f.rel] = f.file;
}
const manifestPath = path.join(DIST, 'examples-manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify({ hash: hash.digest('hex'), files: bundledFiles.map((f) => ({ path: f.rel, exec: f.exec })) }));
assets['examples/manifest.json'] = manifestPath;

console.log(`embedding ${Object.keys(assets).length} assets (${bundledFiles.length} bundled files${REMOTES ? `, including remotes from ${REMOTES}` : ''}): ${Object.keys(assets).join(', ')}`);

const seaConfig = path.join(DIST, 'sea-config.json');
const blob = path.join(DIST, 'sea-prep.blob');
fs.writeFileSync(seaConfig, JSON.stringify({
  main: bundlePath, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, assets,
}, null, 2));
run(process.execPath, ['--experimental-sea-config', seaConfig]);

fs.copyFileSync(process.execPath, OUT);
fs.chmodSync(OUT, 0o755);
if (isMac) spawnSync('codesign', ['--remove-signature', OUT], { stdio: 'inherit' });

// pinned: an unpinned `npx postject` would run whatever was published last, inside the job that builds the release binaries
const POSTJECT = 'postject@1.0.0-alpha.6';
const inject = ['--yes', POSTJECT, OUT, 'NODE_SEA_BLOB', blob,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'];
if (isMac) inject.push('--macho-segment-name', 'NODE_SEA');
run('npx', inject);
if (isMac) run('codesign', ['--sign', '-', OUT]);

for (const f of [bundlePath, seaConfig, blob, manifestPath]) fs.rmSync(f, { force: true });
console.log(`\nbuilt ${path.relative(ROOT, OUT)}  (${(fs.statSync(OUT).size / 1048576).toFixed(0)} MB)`);
