# Config is the single source of truth for models

> v1.27.0. Models are user settings: one authority resolves them, one write path
> persists them, and every surface names the layer a value came from. The audit
> model policy (`docs/backlog/working/1.27.0/audit-model-policy.md`) reads
> this authority; it does not keep a private copy of the rules.

## The authority

`packages/opencode/src/nocowboy/config/model-authority.ts` owns model selection.

| Rule | Where |
|---|---|
| Built-in defaults, one table | `NoCowboyModelAuthority.DEFAULTS` |
| Zero-config default | `NoCowboyModelAuthority.DEFAULT_MODEL` (the `auto` entry) |
| Effective model and source | `NoCowboyModelAuthority.resolve({ agent, effective, global })` |
| One config path and source | `NoCowboyModelAuthority.resolvePath({ path, effective, global })` |
| Which keys name models | `isModelKey` / `modelPathsIn` |

`resolve` returns `{ providerID, modelID, source }` where `source` is one of
`project`, `global`, `default`. There is no anonymous value: every caller
can answer where a model came from.

## Layers and precedence

Precedence is per key: **project > global > defaults**.

| Layer | File | Owns |
|---|---|---|
| Global config | `~/.config/nocowboy/nocowboy.jsonc` | user defaults: `model`, `small_model`, `agent.<name>.model`, permissions, budget |
| Project config | `<project>/nocowboy.jsonc` or `<project>/.nocowboy/nocowboy.jsonc` | project-only settings; model keys only as an explicit override |
| Defaults | `model-authority.ts` | the single fallback table |
| UI model state | `~/.local/share/nocowboy/model.json` | recent / favorite / variant — never the effective model |

The UI state file is not a config layer. The model picker writes recency and
favourites there; `resolve` never reads it, and adding that object to a config
changes nothing (covered by a test).

## Write path: one API, mandatory scope

`packages/opencode/src/nocowboy/config/model-write.ts` is the only writer.

- `NoCowboyModelWrite.write(client, target, input)` takes an explicit target:
  `{ scope: "global" }` or `{ scope: "project", override: true }`. There is no
  implicit default.
- A project override travels as the wire scope `project-override`; the server
  normalizes it back to `project` after accepting the write.
- A project write that carries model keys is refused unless it is marked as an
  override. The TUI and the server apply the same rule
  (`NoCowboyModelWrite.problem`).

Every surface uses it:

| Surface | What it writes | Scope |
|---|---|---|
| Settings model dialog (`model`, `small_model`, `agent.<name>.model`) | model rows | global |
| Agent model dialog | `agent.<name>.model` | global |
| Session model picker | `agent.<name>.model` | global |
| Settings permission / compaction / budget / tools rows | non-model rows | project (unchanged) |

`saveSettingsField` refuses a model row outright, so a model value cannot drift
back into the project file through the generic editor.

## What the UI shows

A focused model row prints the effective value and its source
(`effective: deepseek/deepseek-flash (source: global)`), computed with the same
authority the runtime uses. The model dialogs name the file they write to, taken
from the server-resolved target (`targets.global`), not guessed locally.

## Zero-config

With no model configured anywhere, `resolve` returns `DEFAULT_MODEL` with
source `default`: one explicit default, never a random available model. An
agent without an entry of its own uses its row from the defaults table; a
missing table entry falls back to `DEFAULT_MODEL`.

## Audit models

The audit reads this authority, not a private default:

- `nocowboy/audit/semantic/live.ts` — `resolveCompletionModel` picks an explicit
  `audit.semantic.model`, else the audit agent effective model (already resolved
  here), else `DEFAULT_MODEL`; there is no provider-picks branch.
- `nocowboy/audit/verify/verifier.ts` — `DEFAULT_VERIFIER_MODEL` is
  `defaultFor("reviewer")` from the authority table, so the verifier preset can
  never drift from the reviewer row.
- The tracking ticket `docs/backlog/working/1.27.0/audit-model-policy.md` names
  this item as its authority. That file is backlog-owned and is not edited here, so
  the reference is recorded in this document and in the module headers.

## Project config cleanup

The project `nocowboy.json` no longer duplicates model keys. Every value had to
be present in the global config first; the entries that existed only in the
project were moved to the global config, then the project keys were removed:

| Moved to global | Reason |
|---|---|
| top-level `model`, `small_model` | project-only before the cleanup |
| `agent.nocowboy.model`, `agent.compaction.model`, `agent.summary.model`, `agent.title.model` | project-only before the cleanup |
| `agent.worker.model`, `agent.planner.model`, `agent.auto.model`, `agent.architect.model`, `agent.reviewer.model` | already identical in both layers |

The effective configuration was compared before and after the move and did not
change. The global config was backed up before the edit.

## Tests

`packages/opencode/test/nocowboy/config-single-source.test.ts` covers:

- provider/model parsing and formatting, and malformed values;
- precedence and source attribution (project > global > default);
- the zero-config default and the frozen defaults table;
- model-key detection and nested patch scanning;
- the write path: mandatory scope, override marker, refusal rule, target;
- Settings scope mapping and the effective-value display;
- write, read then resolve, including a project override being unset;
- model state never affecting the resolution.

Run: `cd packages/opencode && bun run test test/nocowboy/config-single-source.test.ts`.

## Evidence

- `cd packages/opencode && bun run typecheck` exits 0 with no diagnostics.
- `cd packages/opencode && bun run test test/nocowboy/config-single-source.test.ts` passes
  whole file.
- Effective config before and after the project cleanup compared equal
  (scripted deep comparison of the merged layers).
- Global config backup: `~/.config/nocowboy/nocowboy.jsonc.bak-1794188208295`.

## Code points

- `packages/opencode/src/nocowboy/config/model-authority.ts` — the authority
- `packages/opencode/src/nocowboy/config/model-write.ts` — the only write path
- `packages/opencode/src/nocowboy/agent/index.ts` — `patchAgents` resolves through the authority; no per-agent literals
- `packages/opencode/src/agent/agent.ts` — passes the global layer to `patchAgents`
- `packages/opencode/src/nocowboy/server/httpapi/groups/config-console.ts` — write scope schema
- `packages/opencode/src/nocowboy/server/httpapi/handlers/config-console.ts` — normalizes the override and refuses implicit project model writes
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-config-model.ts` — scope mapping, effective value, model save
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-field-row.tsx` — effective value and source line
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-settings-model.tsx` — Settings model picker (global)
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-agent-model.tsx` — agent model dialog (global)
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx` — session model picker (global)
- `packages/opencode/src/nocowboy/config/model-state.ts` — UI state only
