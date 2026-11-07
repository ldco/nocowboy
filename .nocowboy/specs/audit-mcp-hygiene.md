# MCP hygiene audit — a dead server must not outlive its package

**Status:** done
**Version:** v1.25.0
**Roadmap id:** audit-mcp-hygiene

## Goal

`mcp-minimize` removed the retired MCP servers from the shipped defaults, but a
default is only one surface. Per-project configs, the user's global config and
`~/.nocowboy/mcp/launch.json` kept declaring servers whose packages no longer
exist (`puppetmaster`, `ralph`, `score-engine`, `ncp-validator`,
`plugin-registry`, `constitution`, `contract-guard`, `git`, `hooks`). A
declaration that "never starts" still looks alive: it is listed, offered for
start, and fails only in a log. The item adds a deterministic check for every
MCP surface, removes the dead declarations, and locks the retirement with
regression tests.

## Acceptance Criteria

- [x] No config contains an MCP with a nonexistent launch path; the check exits
      non-zero (CLI `nocowboy mcp audit`, CI `bun run audit:mcp-hygiene`).
- [x] An enabled server is actually started and handshaken; a failure is a
      `not-starting` finding, never a silent disable.
- [x] Retired names are absent from configs and `packaging/mcp-servers`; the
      audit reports `retired` / `retired-shell` and tests assert both.
- [x] The PM4 config has no `puppetmaster` declaration; `packaging/mcp-servers`
      is empty; regression tests prevent a relapse. PM4 is a separate repository,
      so its in-repo state is proven in the feature doc instead of being edited
      from this tree.
- [x] The report lists servers, status and reason (text and `--json`).
- [x] Dead declarations are removed with a report and a backup:
      9 retired entries from `~/.config/nocowboy/nocowboy.jsonc`, 9 dead launch
      commands from `~/.nocowboy/mcp/launch.json`.

## Design

- `packages/opencode/src/nocowboy/mcp/audit/` — static pass (`static.ts`,
  `parse.ts`), opt-in start pass with an MCP handshake (`start.ts`), discovery +
  `--fix` (`files.ts`), report (`report.ts`), shared types/constants.
- Reuses `Launcher.command`, `commandPaths`/`commandExists`, `mcpServerPort`,
  `McpLifecycle.startOne`, `waitForPort`, `mcpDir`; no parallel launcher.
- `mcpServerPort` now falls back to the config position on a malformed URL
  instead of throwing `ERR_INVALID_URL`.
- CLI: `nocowboy mcp audit [--json] [--start] [--fix] [--config FILE]`.
- CI: `scripts/audit-mcp-hygiene.ts` + `audit:mcp-hygiene` + the `mcp-hygiene`
  job in `.github/workflows/audit-merge-gate.yml`. The CI path never scans the
  developer's home directory.

## Files

- `packages/opencode/src/nocowboy/mcp/audit/*.ts`
- `packages/opencode/src/cli/cmd/mcp.ts`
- `packages/opencode/src/nocowboy/mcp/ports.ts`, `lifecycle.ts`
- `scripts/audit-mcp-hygiene.ts`, `package.json`
- `.github/workflows/audit-merge-gate.yml`
- `packages/opencode/test/nocowboy/mcp-audit.test.ts`,
  `packages/opencode/test/nocowboy/mcp-audit-fix.test.ts`,
  `packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts`,
  `packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts`
- `docs/features/audit-mcp-hygiene.md`

## Verification

```
bun run --cwd packages/opencode test mcp-audit shipped-mcp
bun run --cwd packages/opencode typecheck
bun run scripts/audit-mcp-hygiene.ts
bun run scripts/structure-audit.ts
bun run --cwd packages/opencode --conditions=browser src/index.ts mcp audit
```
