# Contributing

Thanks for helping. The project is dependency-free on purpose (no runtime or dev dependencies), so everything below runs with plain Node.

## Setup

```bash
node -v            # 22.5+ recommended (long-term memory needs node:sqlite); 20.12+ for building binaries
npm start          # runs server.js, opens on http://127.0.0.1:4310
```

## Before you open a PR

```bash
npm run check      # every JS file parses and every lib module loads
npm run lint       # XSS / URL-encoding / eval rules (see scripts/lint.js)
npm test           # node:test, each file in its own process with a throwaway home
npm run test:coverage   # optional: coverage report
```

## Rules of the house

- **Frontend HTML.** Never put a raw value into `innerHTML` / `insertAdjacentHTML`. Escape text with `escapeHtml()`, wrap numbers in `Number()`, build Markdown through `renderMarkdown()`. Values placed in `/api/…` URLs go through `encodeURIComponent()`. `npm run lint` enforces this.
- **No silent `catch {}`.** Log with `log.debug(scope, message, err)` or add a comment that says why ignoring is correct.
- **Security-relevant changes** (permissions, `lib/guard.js`, `lib/protect.js`, sandbox, webfetch) need a test and a line in `SECURITY.md`.
- **Tests.** Call `setup()` from `test/helpers.js` before requiring any `lib/*` module. Prefer a pure-function test; boot `server.js` only for end-to-end behaviour (see `test/token-e2e.test.js`).
- **No new dependencies.** If you think one is unavoidable, open an issue first.
- **Cross-platform.** Code that touches paths, processes or terminals runs on Windows and macOS in CI.

## Reporting vulnerabilities

Privately, through a security advisory on the repository. See `SECURITY.md`.
