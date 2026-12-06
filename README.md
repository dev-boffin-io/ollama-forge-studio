# Ollama Forge Studio v1.1.0

An agentic coding studio for any Ollama endpoint (local or a Cloudflare tunnel URL).
Zero runtime dependencies.

| Use | Node version |
|---|---|
| Running from source | 18+ (22.5+ for long-term memory / recall, which needs `node:sqlite`) |
| Building the single binary (`npm run build`) | 20.12+ (22+ recommended) |

```
Browser ──HTTP/SSE──► server.js ──REST──► Ollama endpoint
                          │
                          └─ agent loop + tools ─► <the directory you launched it in>
                                   └─ sessions / agents / config ─► ~/.studio/<project>/  (in your HOME, not in the project)
```

## Quick start

```bash
cd ~/my-project
node /path/to/ollama-forge-studio/server.js
ollama-forge-studio --port 5000
npm run build            # single binary (Node >= 20.12 on build machine)
```

## Documentation

- [`docs/usage.md`](docs/usage.md) — data layout, CLI/binary, security model, tests, attachments, sessions/export, memory, fleet/dashboard, agents, tools/permissions, slash commands, undo/snapshots, MCP/LSP/skills/hooks, automation, config, API, layout.
- [`SECURITY.md`](SECURITY.md) — security model and reporting.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — contribution workflow.
- [`CHANGELOG.md`](CHANGELOG.md) — notable changes.

## Tests

```bash
npm test
npm run check
npm run lint
npm run test:coverage
```
