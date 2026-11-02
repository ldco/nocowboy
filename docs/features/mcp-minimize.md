# MCP surface minimization: nutausik core, community on demand

> Roadmap id: `mcp-minimize` — status is tracked in `docs/roadmap.json`.

## Description

The shipped default config used to declare 13 MCP servers with `enabled: true`
while only `nutausik` was actually installed. Every other entry either launched a
duplicate `npx`/`uvx` process, failed at bootstrap (`hooks` on port 9212:
`-32000 connection closed`), or pointed at a first-party package that was never
installed (`@nocowboy/mcp-<name>` → Disabled). Cold start paid for 13 failure
modes to get one working server.

The default surface is now **one process**: `nutausik`. Everything else is
native, removed, or off by default and startable on demand from the TUI.

## Final default server list

`packaging/config/nocowboy.json` (copied verbatim by the installer) and the
repo's `packages/opencode/nocowboy.jsonc` declare:

| Server | Vendor | Port | Enabled | Purpose |
| --- | --- | --- | --- | --- |
| `nutausik` | nocowboy | 9210 | **true** | memory, tasks, sessions — the core |
| `context7` | community | 9201 | false | documentation lookup, start on demand |
| `sqlite` | community | 9202 | false | SQLite access, start on demand |
| `puppeteer` | community | 9203 | false | browser automation, start on demand |

`init` writes the same four entries (`nutausik` enabled, community disabled) and
only starts the enabled ones.

## What was removed and why

| Removed | Where | Why |
| --- | --- | --- |
| `git` MCP wrapper | config, `DEFAULT_LAUNCHES` | The native `src/git/*` service, snapshot/worktree code and the shell cover repository work without a process. `git` no longer has an `npx`/`uvx` launch default. |
| `ralph` | config, `packaging/mcp-servers/ralph` | PRD state for a cascade that is no longer used; package was never installed. |
| `puppetmaster` | config, `packaging/mcp-servers/puppetmaster` | Empty shell after v1.4.4. Native `PuppetMaster` detection/PM memory in `src/nocowboy/puppetmaster.ts` is kept; only the MCP server is gone. |
| `score-engine` | config, `packaging/mcp-servers/score-engine` | Dead declaration; no installed package. |
| `ncp-validator` | config, `packaging/mcp-servers/ncp-validator` | Dead declaration; no installed package. |
| `plugin-registry` | config, `packaging/mcp-servers/plugin-registry` | MCP servers are individually launched; a registry process is not part of the cascade. |
| `constitution` | config, `packaging/mcp-servers/constitution`, `complete_task` | See the constitution/contract-guard decision below. |
| `contract-guard` | config, `packaging/mcp-servers/contract-guard` | See below. |
| `hooks` | config | See the hooks decision below. |

The `scripts/publish-all.sh` loop is guarded with `nullglob` so an empty
`packaging/mcp-servers/` does not break publishing.

## Constitution + contract-guard decision: removed as dead declarations

Both packages were never installed, so their checks never ran. The only code
that could have reached the constitution server was an optional, non-blocking
fetch inside `complete_task`; `contract-guard` had no consumer at all.

Decision: **remove them**, do not pretend to enforce them.

- `complete_task` no longer imports `fs`/`os`/`path`, exposes `resolveMcpUrl`,
  or calls `constitution_constitution_check_project`. Its native gate is
  unchanged and still authoritative: run LSP diagnostics, reject on any
  severity-1 error, otherwise forward to `nutausik_task_done`.
- The task-gate code is untouched; no blocking check was lost because none
  existed.
- If a project wants the old rule engine it can still add the server manually in
  its own config; it is simply not a shipped default.

## Hooks decision: native hooks are sufficient

The `hooks` MCP server failed on port 9212 with `-32000 connection closed`, and
the capability is already native:

- session lifecycle hooks live in `src/nocowboy/session/stop-hooks.ts` and the
  session prompt loop (`STOP_HOOK_MAX`);
- plugin hooks are the public `packages/plugin` surface (`session.stop`, tool
  hooks, TUI hooks);
- autopilot/continuation wiring calls these directly.

The MCP entry was removed from the config; the native hooks are the only hooks.
There is no half-state where a config declares a hooks server that is not
installed.

## TUI start/stop on demand

Previously the MCP dialog only had a `toggle` that called
`mcp.connect`/`mcp.disconnect`. For a community server declared with
`enabled: false` nothing was listening, so connect failed — the process could
only be spawned by `nocowboy mcp start <name>`.

Now the dialog has real process control:

- actions `dialog.mcp.start` (`s`) and `dialog.mcp.stop` (`x`) on the selected
  server;
- `space` (`dialog.mcp.toggle`) is context-aware: connected → stop, anything
  else → start;
- `useLocal().mcp.start(name)` / `.stop(name)` dispatch through
  `controlMcp` to the SDK `mcp.start` / `mcp.stop` endpoints.

Server side (`POST /mcp/:name/start` and `/mcp/:name/stop`):

- **start** — resolves the launch command through `Launcher` (launch.json →
  installed package → `DEFAULT_LAUNCHES`), picks the port with
  `mcpServerPort`, spawns the detached proxy via `McpLifecycle.startOne`,
  waits until the port accepts TCP (`waitForPort`), then connects the MCP
  client. Return `false` when there is no launch command or readiness times out.
- **stop** — disconnects the client, then `McpLifecycle.stopOne` signals the
  whole proxy process group.

A community server therefore costs nothing while idle and one process only
while it is wanted.

## Native git coverage

`git` is not an MCP server. `src/git/index.ts` is the native Git service used by
snapshot, session diff, worktree and project code; agent shell commands cover
ad-hoc repository operations. The `git_*` MCP tool family disappears with the
wrapper; no internal consumer called those tools through MCP. The retirements
are asserted by tests so the config cannot quietly grow the wrapper back.

## Key files

- `packaging/config/nocowboy.json`, `packages/opencode/nocowboy.jsonc`
- `packages/opencode/src/cli/cmd/init.ts`
- `packages/opencode/src/nocowboy/mcp/{launcher,ports,lifecycle}.ts`
- `packages/opencode/src/server/routes/instance/httpapi/{groups,handlers}/mcp.ts`
- `packages/opencode/src/cli/cmd/tui/context/mcp-control.ts`
- `packages/opencode/src/cli/cmd/tui/{component/dialog-mcp.tsx,context/local.tsx,config/keybind.ts}`
- `packages/opencode/src/tool/complete_task.ts`
- `packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts`
- `packages/opencode/test/nocowboy/mcp-control.test.ts`
- `packages/opencode/test/nocowboy/{mcp-launcher,mcp-ports,mcp-lifecycle}.test.ts`

## Verification

```
bun test test/nocowboy/config/shipped-mcp-defaults.test.ts \
         test/nocowboy/config/shipped-mcp-ports.test.ts \
         test/nocowboy/mcp-control.test.ts \
         test/nocowboy/mcp-launcher.test.ts \
         test/nocowboy/mcp-ports.test.ts
# 38 pass, 0 fail

bun run typecheck
# clean
```

The defaults test asserts the parsed enabled set is exactly `["nutausik"]`,
community servers are `enabled: false`, and `git` / the retired names are
absent from both the config and `packaging/mcp-servers/`. The control test
asserts a connected server maps to `stop`, any other state to `start`, and that
each action dispatches to the matching SDK call.
