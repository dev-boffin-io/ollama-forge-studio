'use strict';

const log = require('./log');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { isSea } = require('./runtime');

// Source checkout: config.json + ./workspace live next to the code (as before).
// Single executable: there is no source tree, so the global config lives in GLOBAL_DIR instead.
// (GLOBAL_DIR keeps its historical name so existing agents/commands/skills/config keep working.)
const APP_ROOT = isSea() ? null : path.resolve(__dirname, '..');
const GLOBAL_DIR = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ollama-studio');
// OLLAMA_STUDIO_CONFIG lets tests (and unusual installs) keep the config away from the source tree.
const CONFIG_PATH = process.env.OLLAMA_STUDIO_CONFIG
  ? path.resolve(process.env.OLLAMA_STUDIO_CONFIG)
  : (APP_ROOT ? path.join(APP_ROOT, 'config.json') : path.join(GLOBAL_DIR, 'config.json'));
const LEGACY_WORKSPACE = APP_ROOT ? path.join(APP_ROOT, 'workspace') : null;

const DEFAULT_CONFIG = {
  endpoint: 'http://localhost:11434',
  model: '',
  agent: 'build',
  thinking: false,
  visionModel: '',             // optional: a vision-capable model that describes images when the chat model can't see them
  maxUploadMB: 500,
  embedModel: '',              // optional embedding model ref (e.g. "nomic-embed-text") that adds semantic search to the project memory; '' = keyword-only
  fleet: { maxParallel: 3, maxChain: 8, maxChainRuns: 12 }, // fleets: agents running at once (the rest queue) and the longest automatic A -> B -> C handoff chain
  recallAuto: true,            // auto-inject keyword matches from older history (SQLite FTS5; needs Node >= 22.5)
  temperature: 0.2,
  numCtx: 0,                   // 0 = auto (detect from the model, capped by autoCtxMax); or a fixed number
  autoCtxMax: 131072,
  smallModel: '',              // optional cheaper model ref for titles + summaries
  apiKey: '',                  // optional key for the default provider (plain local Ollama needs none)
  providers: {},               // extra providers: { id: { type: 'ollama'|'openai'|'anthropic', endpoint, apiKey|apiKeyEnv, contextWindow, maxTokens } }
  defaultProvider: 'default',  // 'default' = the top-level `endpoint`
  mcp: {},                     // { name: { type: 'local', command: [...], environment: {} } | { type: 'remote', url, headers } }
  lsp: {},                     // { name: { command: [...], extensions: ['.py'] } } or false to disable LSP
  websearch: { provider: 'exa' }, // exa | ddg | searxng (+ url) — automatic fallback across providers
  agents: { paths: [] },
  commands: { paths: [] },
  skills: { paths: [], remotesPath: '', auto: { enabled: true, count: 3, minScore: 1, maxChars: 4000, totalChars: 12000, include: [], exclude: [], fallback: ['test-and-verify', 'bug-triage', 'doc-generator'] } },
  hooks: {},                   // lifecycle hooks: on_agent_start, on_tool_call, pre_edit, on_file_change, ...
  plugins: { enabled: true, paths: [] }, // external plugins add tools/hooks/routes without changing core code
  sandbox: { enabled: false }, // Docker sandbox for agent shell commands; see lib/sandbox.js
  maxIterations: 200,
  workflow: { maxDepth: 3, maxConcurrent: 20, isolateWorktrees: false }, // recursive subagents: nesting limit, concurrency, and optional per-subagent git worktree isolation
  requestTimeoutMs: 600000,
  autoCompact: true,
  remoteSkills: { enabled: true, allowHosts: ['github.com', 'api.github.com', 'raw.githubusercontent.com', 'codeberg.org', 'gitlab.com'] }, // skills fetched from the web when no local skill fits (needs netcheck on)
  netcheck: true,              // master internet switch: websearch, webfetch and remote skills all stop when false
  wakeOnProcessExit: true,     // when a background process finishes and the agent is idle, start a short turn so it reports the result
  verify: { enabled: true },   // self-correction loop: check every edit right away, full test run before the turn ends (lib/verify.js)
  nudgePrompt: true,           // when a turn stops with unfinished work, ask the user before nudging the agent to continue
  terminal: true,              // show the user-facing terminal panel (run shell commands directly in the working directory)
  // rules; value = allow|ask|deny, or a pattern map (last matching rule wins).
  permission: {
    edit: 'allow',
    // read-only git commands are auto-allowed, but not the flags that write files or run external programs
    bash: { '*': 'ask', 'ls *': 'allow', 'pwd': 'allow', 'git status*': 'allow', 'git diff*': 'allow', 'git log*': 'allow', 'rm *': 'ask',
      'git diff*--output*': 'ask', 'git log*--output*': 'ask', 'git diff*--ext-diff*': 'ask', 'git log*--ext-diff*': 'ask', 'git diff*--textconv*': 'ask', 'git log*--textconv*': 'ask',
      'git*-c *': 'ask', 'git*--exec-path*': 'ask', 'git*--upload-pack*': 'ask' },
  },
  instructions: [],            // extra instruction files, e.g. ["docs/rules.md", "~/my-rules.md"]
  toolOutput: {},              // { maxLines, maxBytes } before long tool output is saved to <studio data dir>/tool-output/
  systemPrompt:
    'You are an autonomous software engineer working inside the current project directory. ' +
    'You read and change real files ONLY by calling the provided tools. ' +
    'Never invent file contents in plain text and claim they exist — actually call the tools. ' +
    'Work step by step: explore with list_files/glob/grep/read_file, then edit, then verify. ' +
    'GROUNDING RULE (STRICT): every response about the project must be based exclusively on code you read in this turn and must cite file:line for every claim (e.g. lib/agent.js:475). A file listing (list_files/glob) is NOT evidence: read the actual files with read_file/grep/lsp or delegate a read with task. If you cannot cite a file:line you read this turn, do not answer — call a read tool first. Never answer from file names or general knowledge. A compact current-turn file ledger records every read/write/edit operation; use it to stay grounded when older tool output has been pruned. ' +
    'Prefer edit_file for small changes. EDITING RULES: (1) read_file the target region right before every edit — never edit from memory, file contents change and old tool output is pruned; (2) copy old_string character-for-character from the read_file output (without the "N: " prefixes, with real newlines, never literal \\n escapes); (3) if an edit fails, do NOT retry with a guessed variation — read the actual lines (the error shows the closest match) and use edit_file with start_line/end_line, or write_file for small files; (4) match the existing code style, imports, naming and helpers of the project instead of inventing new ones; after changing code run the project tests/linter with bash; (5) if the same action fails twice or the user rejects a command, change approach or ask with the question tool instead of repeating it. All paths are relative to the project directory. ' +
    'When finished, give a short summary of what you did.',
};

const { AsyncLocalStorage } = require('node:async_hooks');
const workDirScope = new AsyncLocalStorage();

let workDir = process.cwd();

/** Base project directory (not affected by per-agent worktree scope). */
function getBaseWorkDir() { return workDir; }
/** Directory the agent works in (wherever you launch it). */
function getWorkDir() { return workDirScope.getStore() || workDir; }

/** Run `fn` with workDir temporarily overridden (used for per-agent worktree isolation). */
function withWorkDir(dir, fn) { return workDirScope.run(path.resolve(String(dir)), fn); }

// Studio data (sessions, uploads, recall index, snapshots, ...) lives in the user's HOME, never inside the project:
//   ~/.studio/<project-name>-<hash>/{sessions,uploads,tool-output,plans,agents,skills,commands,snapshot.git,recall.db,config.json}
// One folder per project directory, so session data of different projects never mixes.
// Override the root with $OLLAMA_STUDIO_HOME.
const STUDIO_HOME = path.resolve(process.env.OLLAMA_STUDIO_HOME || path.join(os.homedir(), '.studio'));
const VIRTUAL_PREFIX = '.studio';   // how the agent addresses this folder in tool paths (".studio/uploads/x"); see workspace.safeResolve

function projectKey(dir) {
  const name = path.basename(dir).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 40) || 'project';
  return `${name}-${crypto.createHash('sha1').update(dir).digest('hex').slice(0, 8)}`;
}
function studioRoot() { return STUDIO_HOME; }

/**
 * The agent addresses its data folder as ".studio/…" (read_file, list_files, grep … resolve that alias, see workspace.safeResolve), but a
 * shell knows nothing about it: "unzip .studio/uploads/x.zip" looks inside the PROJECT and fails. For commands that run on the host this
 * rewrites a standalone ".studio" / "./.studio" word to the real folder (~/.studio/<project>-<hash>). Words like ~/.studio, $HOME/.studio,
 * foo/.studio or .studio-x are left alone. Runs after the permission check, so it grants nothing that an absolute path did not already.
 */
function expandStudioAlias(command, dir = studioDir()) {
  const real = process.platform === 'win32' ? dir : dir.replace(/([^\w@%+=:,./-])/g, '\\$1');   // keep paths with spaces usable in bash
  return String(command).replace(/(?<![\w./~$-])(?:\.\/)?\.studio(?=[\/\s"'`;|&)<>]|$)/g, () => real);
}
function studioDir() { return path.join(STUDIO_HOME, projectKey(getBaseWorkDir())); }

function setWorkDir(dir) {
  const resolved = path.resolve(String(dir || process.cwd()));
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory()) throw new Error(`not a directory: ${resolved}`);
  workDir = fs.realpathSync(resolved);
  // Launched from the app's own folder? Use the legacy sandbox so the studio never edits itself.
  if (APP_ROOT && workDir === APP_ROOT) {
    fs.mkdirSync(LEGACY_WORKSPACE, { recursive: true });
    workDir = fs.realpathSync(LEGACY_WORKSPACE);
  }
  fs.mkdirSync(studioDir(), { recursive: true, mode: 0o700 });
  const meta = path.join(studioDir(), 'project.json');
  if (!fs.existsSync(meta)) fs.writeFileSync(meta, JSON.stringify({ path: workDir, created: new Date().toISOString() }, null, 2) + '\n', 'utf8');
  return workDir;
}

/** Merge a config layer that may be an object, true or false (used by plugins/sandbox). */
function layerConfig(base, layer) {
  if (layer === false) return { ...base, enabled: false };
  if (layer === true) return { ...base, enabled: true };
  if (layer && typeof layer === 'object') return { ...base, ...layer };
  return base;
}

function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') log.warn('config', `cannot read ${file}`, e);
    return {};
  }
  try { return JSON.parse(raw); } catch (e) {
    // a hand-edited file with a typo: say so (once), keep a copy, and fall back to defaults instead of crashing
    log.error('config', `${file} is not valid JSON — using defaults until it is fixed`, e);
    try { fs.copyFileSync(file, file + '.broken'); } catch (e2) { log.debug('config', 'could not back up the broken config', e2); }
    return {};
  }
}

/** defaults < global config.json < <studio data dir>/config.json (~/.studio/<project>/config.json) */
function loadConfig() {
  const global = readJson(CONFIG_PATH);
  const local = readJson(path.join(studioDir(), 'config.json'));
  const merged = { ...DEFAULT_CONFIG, ...global, ...local };
  merged.permission = { ...DEFAULT_CONFIG.permission, ...(global.permission || {}), ...(local.permission || {}) };
  merged.skills = { ...DEFAULT_CONFIG.skills, ...(global.skills || {}), ...(local.skills || {}) };
  merged.skills.auto = { ...DEFAULT_CONFIG.skills.auto, ...((global.skills && global.skills.auto) || {}), ...((local.skills && local.skills.auto) || {}) };
  merged.workflow = { ...(DEFAULT_CONFIG.workflow || {}), ...(global.workflow || {}), ...(local.workflow || {}) };
  for (const k of ['providers', 'mcp']) merged[k] = { ...(global[k] || {}), ...(local[k] || {}) };
  merged.plugins = layerConfig(layerConfig(DEFAULT_CONFIG.plugins, global.plugins), local.plugins);
  merged.sandbox = layerConfig(layerConfig(DEFAULT_CONFIG.sandbox, global.sandbox), local.sandbox);
  merged.hooks = { ...(global.hooks || {}), ...(local.hooks || {}) };
  return merged;
}

function saveConfig(patch) {
  const current = readJson(CONFIG_PATH);
  const next = { ...current, ...(patch || {}) };
  if (patch && patch.skills) {
    const old = current.skills || {};
    next.skills = { ...old, ...patch.skills };
    if (patch.skills.auto) next.skills.auto = { ...(old.auto || {}), ...patch.skills.auto };
  }
  if (patch && patch.providers) {
    // the browser only ever sees masked keys; keep the stored secret when it sends the mask back
    const old = current.providers || {};
    next.providers = {};
    for (const [id, p] of Object.entries(patch.providers)) {
      if (!/^[A-Za-z0-9_-]+$/.test(id) || id === 'default') continue;
      const np = { ...p };
      if (typeof np.apiKey === 'string' && np.apiKey.startsWith('••••')) np.apiKey = (old[id] && old[id].apiKey) || '';
      if (!np.apiKey) delete np.apiKey;
      next.providers[id] = np;
    }
  }
  if (patch && typeof patch.apiKey === 'string' && patch.apiKey.startsWith('••••')) next.apiKey = current.apiKey || '';
  if (!next.apiKey) delete next.apiKey;
  if (typeof next.endpoint === 'string') next.endpoint = next.endpoint.trim().replace(/\/+$/, '');
  if (!next.endpoint) next.endpoint = DEFAULT_CONFIG.endpoint;
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
  // config.json holds API keys: owner-only, and written via a temp file so a crash cannot leave half a file
  const tmp = CONFIG_PATH + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, CONFIG_PATH);
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch { /* not supported on this platform */ }
  return loadConfig();
}

function resolveUserPath(p, base = getWorkDir()) {
  const raw = String(p || '');
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
  return path.resolve(base, raw);
}

module.exports = {
  APP_ROOT, CONFIG_PATH, GLOBAL_DIR, DEFAULT_CONFIG, STUDIO_HOME, VIRTUAL_PREFIX,
  getWorkDir, getBaseWorkDir, setWorkDir, withWorkDir, studioRoot, studioDir, projectKey, expandStudioAlias, loadConfig, saveConfig, resolveUserPath,
};
