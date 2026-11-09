# ADR-012: The MCP daemon identifies its build in-band and startOne replaces a stale one

**Status:** Accepted
**Date:** 2026-11-09
**Author:** NoCowboy Worker
**Related:** `packages/opencode/src/index.ts` (`__nutausik` branch),
`packages/opencode/src/nocowboy/mcp/lifecycle.ts` (`doStart`, `startOne`,
`stopOne`, `readBuild`, `buildMismatch`), `packages/opencode/src/nocowboy/mcp/launcher.ts`,
`packages/opencode/src/nocowboy/build-identity.ts`,
`packages/nutausik/src/mcp/index.ts` (`startMcpServer`, `serverInfo`),
`packages/nutausik/src/version.ts`. Release v1.27.1.

## Context

On 2026-11-09 the shared NUTAUSIK MCP daemon (`pid 7200`, started
2026-11-08 18:57) outlived a harness upgrade and kept executing the old code
from a deleted inode — `/proc/7200/exe -> …/nocowboy (deleted)`. The schema fix
`initFreshSchema → initSchema` was committed at 02:23 and the binary rebuilt at
03:21, yet the daemon still ran the pre-fix code. Databases on
`schema_version=37` failed every call with `no such column: feature_id`, while
NoCowboy's own database and `~/.nutausik` on v39 worked — NUTAUSIK "sometimes
worked", which made the cause look like a data bug instead of a process bug.

`McpLifecycle` verified a pid and its argv only. Both survive an upgrade: the
pid is the same process and the argv is the same command string. `NUTAUSIK_VERSION`
is a static `'0.5.0'`, so even the version reported in `serverInfo` cannot
distinguish two harness builds. The only treatment was a manual
`nocowboy mcp stop nutausik` + `nocowboy mcp start nutausik`, which had to be
repeated after every upgrade.

## Decision

**1. Build identity travels in-band.** `packages/opencode/src/index.ts` passes
`BuildIdentity.id()` into `startMcpServer({ version })` in the hidden
`__nutausik` branch. `startMcpServer` accepts an optional version and defaults to
`NUTAUSIK_VERSION`, so the standalone npm package keeps its package version. The
daemon reports the id as `serverInfo.version` in the MCP `initialize` result: any
client that reads the handshake sees which harness build is actually answering.

**2. The lifecycle records the build out-of-band.** `McpLifecycle.doStart` writes
a sidecar `<name>.build` in `mcpDir()` containing `BuildIdentity.id()` at the
moment the proxy was spawned. The sidecar is the only evidence that exists
independently of the live process; `stopOne` removes it with the pid file.

**3. `startOne` refuses to return a stale daemon.** Before returning "running",
`startOne` compares the sidecar with the current `BuildIdentity.id()`. On a
mismatch — or when the sidecar is missing, which means the proxy predates this
mechanism and cannot be proven current — it runs `stopOne` + `doStart` under the
existing single-flight guard, so concurrent callers still spawn one process.

**4. A restart is safe because the daemon is stateless.** The proxy is a thin
HTTP front end: one POST per call, no session state that a restart loses. The
port is kept in `ports.json`, so the URL does not change across the restart.
`startOne` waits for the old pid to disappear before spawning the replacement
(otherwise the new proxy races the dying listener for the port) and then waits
for the new process to accept connections. The check itself never talks to the
old process — it is a file comparison plus a process liveness signal — so a
process whose binary is deleted cannot answer with its own verdict and cannot
keep itself alive.

## Consequences

- After any upgrade the first `startOne` replaces the stale daemon; no human
  runs `mcp stop` and no manual `kill` is needed.
- Two harness builds still share one port and one daemon: the last `startOne`
  wins, and both sides agree because they read the same sidecar. A stale binary
  restarts the daemon into the newer build instead of continuing to serve old
  code.
- The check is cheap (one small file read) and happens on every `startOne`, not
  on every tool call.
- A daemon started before this change has no sidecar and is replaced once.
- `test/nocowboy/mcp-build-id.test.ts` reproduces the incident against a real
  proxy: build one starts, the sidecar is rewritten by build two, `startOne`
  replaces the process, the old pid is gone and the sidecar names the new build.
  `test/nocowboy/nutausik-mcp-inband.test.ts` proves the in-band signal by
  spawning `__nutausik` and reading `serverInfo.version` from the handshake.
