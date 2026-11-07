# MCP hygiene audit: a dead server must not outlive its package

> Roadmap id: `audit-mcp-hygiene` — status is tracked in `docs/roadmap.json`.

## Description

`mcp-minimize` removed the retired MCP servers from the *shipped* defaults, but a
default is only one of the surfaces a server can be declared on. Three more
survived the retirement and kept declaring servers whose packages no longer
exist:

1. the user's global config (`~/.config/nocowboy/nocowboy.jsonc`);
2. the launcher's `~/.nocowboy/mcp/launch.json`;
3. per-project configs (`nocowboy.json`, `.nocowboy/nocowboy.jsonc`).

Such an entry "never starts" but looks alive: `mcp list` prints it, the TUI
offers to start it, and the only symptom is a `MODULE_NOT_FOUND` buried in an MCP
log. On this machine the global config still declared **9** retired servers
(seven shells plus `git` and `hooks`, two of them `enabled: true`) and
`launch.json` still declared **9** launch commands pointing at
`packaging/mcp-servers/<name>/dist/index.js` paths that do not exist. That is the
class of dead declaration this item eliminates and locks out.

## What the check does

`packages/opencode/src/nocowboy/mcp/audit.ts` audits every declaration and emits
one report: server, status, reason.

**Static pass (deterministic, no process, no network):**

| Check | Finding |
| --- | --- |
| Server name is retired (`constitution`, `contract-guard`, `git`, `hooks`, `ncp-validator`, `plugin-registry`, `puppetmaster`, `ralph`, `score-engine`) | `retired` |
| A local launch command has an absolute path that does not exist | `missing-launch-path` |
| A first-party server has no installed `@nocowboy/mcp-<name>` / `@nocowboy/<name>` and no launch command | `missing-package` |
| A remote `url` is not parseable | `invalid-url` |
| Two names in one document launch the same target | `duplicate` |
| A server entry has no `type`, an empty command, or a non-object value | `invalid-entry` |
| A config file is not parseable JSONC or `mcp` is not an object | `invalid-config` |
| A retired shell directory still exists under `packaging/mcp-servers` | `retired-shell` |

**Start pass (explicit `--start`):** every enabled server is resolved through the
existing `Launcher` (launch.json → installed package → default) and started
through `McpLifecycle.startOne` on its configured port, then an MCP
`initialize` + `tools/list` handshake must succeed (`StreamableHTTPClientTransport`).
A failure is reported as `not-starting` with the error and the server stays
enabled — the check never silently disables it. The proxy closes its listener
when the child dies, so the handshake is an honest liveness signal; a plain TCP
probe alone would pass against a half-dead proxy.

Reuse, not a parallel runtime: the audit calls `Launcher.command`,
`commandPaths`/`commandExists`, `mcpServerPort`, `McpLifecycle.startOne`,
`waitForPort` and `mcpDir` from the existing modules. It adds no launcher.

## Surfaces audited

| Surface | How | Cleaned |
| --- | --- | --- |
| `<root>/nocowboy.json`, `nocowboy.jsonc` | discovered | no MCP block |
| `<root>/.nocowboy/nocowboy.json(c)` | discovered | none in this repo |
| `~/.config/nocowboy/nocowboy.json(c)` | `nocowboy mcp audit` | **9 retired declarations removed** |
| `~/.nocowboy/mcp/launch.json` (`NOCOWBOY_MCP_DIR`) | `nocowboy mcp audit` | **9 dead launch commands removed** |
| `packaging/config/nocowboy.json` (installer source) | repo gate + tests | no findings |
| `packages/opencode/nocowboy.jsonc` (source checkout) | repo gate + tests | no findings |
| `<root>/packaging/mcp-servers` | repo gate + tests | directory absent/empty |

The shipped defaults stay at one enabled process (`nutausik`); community servers
stay declared with `enabled: false` and are started on demand. Nothing in the
default surface changed.

### Dead declarations removed (report from the live run)

From `~/.config/nocowboy/nocowboy.jsonc`:
`plugin-registry`, `puppetmaster`, `ralph`, `constitution`, `ncp-validator`,
`contract-guard`, `score-engine`, `git`, `hooks`.

From `~/.nocowboy/mcp/launch.json`:
`constitution`, `plugin-registry`, `puppetmaster`, `ralph`, `ncp-validator`,
`contract-guard`, `score-engine`, `git`, `hooks`.

Both files are backed up (`<file>.bak-<epoch>`) before the rewrite; JSONC
comments and formatting are preserved (`jsonc-parser.modify`). After the fix the
same audit reports `11 server declaration(s), 0 error(s) — clean`.

## Packaging shells

`packaging/mcp-servers` no longer exists in the repository tree, and the audit
reports any retired directory that reappears as `retired-shell`. The regression
test asserts the directory is empty (or absent), and the existing tracked-package
test still asserts no retired `package.json` ships.

## PuppetMaster 4: not reachable from this checkout — pinned by test

The PM4 config is **not part of this repository** and is not reachable from this
checkout, so this branch does not edit it. The in-repo rule is what the branch
owns, and it is pinned by tests:

- `shipped-mcp-defaults.test.ts` — "retired first-party servers are absent from
  the config": `puppetmaster` (and the other seven retired names) must be
  `undefined` in `packaging/config/nocowboy.json`;
- the same file asserts `packaging/mcp-servers` is empty and no retired package
  is tracked;
- `mcp-audit.test.ts` — a `puppetmaster` declaration is a `retired` finding and
  its status is `retired`, so the dead declaration fails any audit run.

If the PM4 checkout is available on a machine, the gate is the same command run
in that directory:

```
cd /path/to/PuppetMaster4 && nocowboy mcp audit
```

It exits non-zero on a `puppetmaster` declaration. For the record, the external
PM4 checkout observed during this task had a `nocowboy.jsonc` with only
`$schema`, `lang` and `snapshot` — no `mcp` block — and no `packaging/`
directory; that observation is evidence about that checkout, not a dependency of
this repository's gate.

## Usage

```
nocowboy mcp audit                 # static report, exit 1 on any error finding
nocowboy mcp audit --json          # machine-readable report
nocowboy mcp audit --fix           # remove retired/missing-path declarations
nocowboy mcp audit --start         # additionally start enabled servers and handshake
nocowboy mcp audit --config FILE   # audit an extra config file
```

CI / merge gate (enforced by the `mcp-hygiene` job in
`.github/workflows/audit-merge-gate.yml`, on every PR and trunk push):

```
bun run scripts/audit-mcp-hygiene.ts          # static, hermetic (no user home)
bun run scripts/audit-mcp-hygiene.ts --start  # also verify enabled servers
```

The script always audits `packaging/config/nocowboy.json` and
`packages/opencode/nocowboy.jsonc`, never the developer's home directory, so the
verdict is identical on every machine.

## Report shape

```
MCP audit — 11 server declaration(s)
  ✓ nutausik [ok] remote http://127.0.0.1:9210/mcp
      enabled; launch path and package verified
      /home/user/.config/nocowboy/nocowboy.jsonc
  ○ context7 [disabled] remote http://127.0.0.1:9201/mcp
      declared with enabled=false; starts on demand
      /home/user/.config/nocowboy/nocowboy.jsonc
Findings: none
Summary: 11 server(s), 0 error(s), 0 warning(s) — clean
```

Each finding carries `source`, `server`, `kind`, `severity` and a human reason;
`--json` prints the same object.

## Fixed along the way

`mcpServerPort` (`src/nocowboy/mcp/ports.ts`) threw `ERR_INVALID_URL` on a
malformed remote `url`, which crashed both the audit and `mcp start` before the
finding could be reported. It now falls back to the config position; the audit
reports the malformed URL as `invalid-url`. Regression tests in
`test/nocowboy/config/shipped-mcp-ports.test.ts`.

## Key files

- `packages/opencode/src/nocowboy/mcp/audit.ts` — checks, fix plan, report, orchestration
- `packages/opencode/src/cli/cmd/mcp.ts` — `nocowboy mcp audit`
- `packages/opencode/src/nocowboy/mcp/ports.ts` — malformed-url fallback
- `packages/opencode/src/nocowboy/mcp/lifecycle.ts` — `mcpDir` exported for the audit
- `scripts/audit-mcp-hygiene.ts`, `package.json` — `audit:mcp-hygiene` gate
- `.github/workflows/audit-merge-gate.yml` — `mcp-hygiene` CI job
- `packages/opencode/test/nocowboy/mcp-audit.test.ts` — audit, start, fix, report
- `packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts` — shipped surfaces clean
- `packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts` — port fallback

## Acceptance criteria

- [x] No config contains an MCP with a nonexistent launch path; the gate exits 1.
- [x] An enabled server is started and handshaken; a failure is a `not-starting`
      finding, not a silent disable.
- [x] Retired names are absent from configs and `packaging/mcp-servers`; the audit
      and tests enforce both.
- [x] PM4 state proven (separate repo, no `mcp` block); packaging shells empty;
      regression tests added.
- [x] Report lists servers, status and reason (`nocowboy mcp audit`, `--json`).
