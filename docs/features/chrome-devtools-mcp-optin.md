# Chrome DevTools MCP is a known opt-in server, never an auto-start

> Roadmap id: `chrome-devtools-mcp-optin` — status is tracked in `docs/roadmap.json`.
>
> **Superseded in part by `mcp-minimize`:** the constitution and contract-guard
> servers described below were removed as dead declarations, and `complete_task`
> no longer performs the optional constitution fetch (`resolveMcpUrl` is gone).
> The chrome-devtools opt-in posture is unchanged.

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
   silently disappear. `contract-guard` was moved off `9210` at the time; it has
   since been removed entirely by `mcp-minimize` (`nutausik` stays on `9210`,
   which is hardcoded in `nutausik-auto-wire.ts` and the memory adapter).
   `packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts` now fails
   on any duplicate remote port, and also asserts `chrome-devtools` is absent.
2. `complete_task` used to hardcode/port-map the constitution server. That
   optional check was dead (the package was never installed) and was removed by
   `mcp-minimize`; LSP diagnostics remain the native completion gate.

## Key files

- `packages/opencode/src/nocowboy/mcp/launcher.ts`
- `packaging/config/nocowboy.json`
- `packages/opencode/test/nocowboy/mcp-launcher.test.ts`
- `packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts`

## Verification

- `bun test test/nocowboy/mcp-launcher.test.ts` — the default resolves with
  `--isolated --headless --no-usage-statistics --no-performance-crux`; the name
  is classified as third-party.
- `bun test test/nocowboy/config/shipped-mcp-ports.test.ts` — unique remote
  ports, no `chrome-devtools` in the shipped config (mutation-checked: giving
  two remote servers the same port fails the test).
- `bun run typecheck` — clean.
- Live smoke test through the MCP proxy on `127.0.0.1:9219`: `initialize` →
  `serverInfo chrome_devtools 1.12.0`, `tools/list` → 32 tools, `list_pages`
  started headless Chrome, `navigate_page` reached `https://example.com`.
