# Chrome DevTools MCP is a known opt-in server, never an auto-start

> Roadmap id: `chrome-devtools-mcp-optin` — status is tracked in `docs/roadmap.json`.

## Description

`ChromeDevTools/chrome-devtools-mcp` is the official browser MCP server from the
Chrome DevTools team. It is strictly better than the generic puppeteer default at
what it does: 32 tools covering navigation, network requests, console messages
with source-mapped stacks, performance traces with insights, Lighthouse audits,
CSS inspection, emulation and memory debugging.

It is now a **known** launch default — `Launcher.command("chrome-devtools")`
resolves it without a hand-written `launch.json` — but it is deliberately **not**
added to `packaging/config/nocowboy.json`:

- it needs a local Chrome / Chromium, which not every machine has;
- an idle browser proxy is a long-lived process for a capability most sessions
  never use;
- its own defaults send Google usage statistics and CrUX trace URLs, which is
  unacceptable as a silent default for this product.

The default command therefore pins the privacy and isolation posture:

```
npx -y chrome-devtools-mcp@latest --isolated --headless \
  --no-usage-statistics --no-performance-crux
```

`--isolated` uses a throwaway profile (never the user's cookies), `--headless`
works without a display, and the two `--no-*` flags disable Google reporting.
A `~/.nocowboy/mcp/launch.json` entry overrides any of it, including pointing at
an already-running Chrome via `--browserUrl`.

## Two defects found while auditing the same MCP surface

1. `packaging/config/nocowboy.json` bound both `nutausik` and `contract-guard`
   to `127.0.0.1:9210`. The installer copies this file verbatim for a fresh
   account, so two proxies would fight for one port and one server would
   silently disappear. `contract-guard` moved to `9213` (`nutausik` stays on
   `9210`, which is hardcoded in `nutausik-auto-wire.ts` and the memory adapter).
   `packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts` now fails
   on any duplicate remote port, and also asserts `chrome-devtools` is absent.
2. `complete_task` hardcoded the constitution server at `127.0.0.1:9216`, but
   MCP ports are dynamic (`mcpServerPort`). The optional constitution check
   therefore never ran. `resolveMcpUrl` now takes the env override first, then
   the port lifecycle actually wrote to `~/.nocowboy/mcp/ports.json`, and skips
   the check when the server was never started.

## Key files

- `packages/opencode/src/nocowboy/mcp/launcher.ts`
- `packages/opencode/src/tool/complete_task.ts`
- `packaging/config/nocowboy.json`
- `packages/opencode/test/nocowboy/mcp-launcher.test.ts`
- `packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts`
- `packages/opencode/test/tool/complete-task-url.test.ts`

## Verification

- `bun test test/nocowboy/mcp-launcher.test.ts` — the default resolves with
  `--isolated --headless --no-usage-statistics --no-performance-crux`; the name
  is classified as third-party.
- `bun test test/nocowboy/config/shipped-mcp-ports.test.ts` — unique remote
  ports, no `chrome-devtools` in the shipped config (mutation-checked: restoring
  the duplicate makes it fail with `contract-guard reuses port 9210`).
- `bun test test/tool/complete-task-url.test.ts` — port map, env override,
  missing map, absent server.
- `bun run typecheck` — clean.
- Live smoke test through the MCP proxy on `127.0.0.1:9219`: `initialize` →
  `serverInfo chrome_devtools 1.12.0`, `tools/list` → 32 tools, `list_pages`
  started headless Chrome, `navigate_page` reached `https://example.com`.
