# Unreachable cleanup — reachability analysis, deletions, ghost markers

> Roadmap id: `unreachable-cleanup`.

Scope: remove **only confirmed-unreachable** code in `packages/opencode/src/nocowboy/`
and the ghost `nocowboy_change` markers outside the out-of-scope directories.
`lancedb.ts`, `data-migration*`, `config/*`, `session/*` and `tool/*` were never
touched.

## Method

No dead-code dependency was available (no `knip`, `ts-prune`, `ts-morph` in the
workspace), and adding one is forbidden. The analysis used the tools already in
the repo, in four passes:

1. **File-level import graph.** A static scan of every `import … from`,
   `export … from`, side-effect `import`, `require()` and dynamic `import()`
   literal under `packages/opencode/{src,script,test}`, `scripts/` and `tools/`.
   Specifiers were resolved for relative paths, `@/*`, `@tui/*` and `src/*`
   (including `.ts`, `.tsx`, `index.ts`). Roots: every file outside
   `src/nocowboy/` plus the two worker entrypoints that are referenced by string
   path in `script/build.ts` (`indexing-worker.ts`, `session-export/worker.ts`).
   The result is a transitive reachability closure over `src/nocowboy/`.
2. **Symbol-level scan.** Every exported declaration (and `export { … }` list)
   in scope was counted across all source, script and test files. An export with
   zero references outside its own file and no reference inside it is dead.
3. **Compiler diagnostic.** `tsgo --noEmit --noUnusedLocals` was run as a
   cross-check; its `src/nocowboy/**` output matched the symbol scan and found
   unused imports (not deleted wholesale — only the symbols listed below).
4. **String-registry review.** Every candidate was checked against dynamic
   import, `import.meta.glob`, `readdir`-based loaders, the CLI command table
   (`nocowboy/commands.ts`), the `.nocowboy/command/` markdown commands and
   `package.json` string paths before deletion.

Ambiguous symbols were kept (see “Kept as ambiguous”).

## Confirmed unreachable and deleted

14 files, 969 lines total; the diff is deletions only.

| File | Lines | Why unreachable |
| --- | ---: | --- |
| `cli/cmd/tui/info-screen.tsx` | 251 | `InfoScreen` never imported; no route/plugin references it |
| `components/tips.tsx` | 119 | old `Tips` component; the live one is `cli/cmd/tui/feature-plugins/home/tips.tsx` |
| `generate-cli-docs.ts` | 41 | no importer; writes to `packages/kilo-docs/`, which does not exist in this tree. `script/generate-cli-docs.ts` points at the non-existent `src/kilocode/generate-cli-docs.ts` and never reaches this file |
| `index.ts` | 7 | root re-export barrel, zero importers (every consumer imports the concrete modules) |
| `memory-audit.ts` | 109 | `findDuplicates` / `formatDuplicateWarning` have zero references; the hook was never wired |
| `sandbox-diff.ts` | 171 | `DiffSandbox` has zero references; the `/sandbox` command was consolidated into `.nocowboy/command/sandbox.md`, which instructs the agent to run git directly instead of calling this module |
| `sandbox.ts` | 62 | `wrapCommand` / `isDockerAvailable` have zero references; Docker mode is likewise a markdown instruction |
| `score-widget.tsx` | 30 | `ScoreWidget` has zero references |
| `snapshot/index.ts` | 2 | barrel re-export; `src/snapshot/index.ts` imports `track`/`diff-full` directly |
| `task/events.ts` | 14 | only imported by the dead `task/index.ts` barrel |
| `task/gate-state.ts` | 17 | only imported by the dead `task/index.ts` barrel |
| `task/gate.ts` | 71 | `decide` / `MAX_TASK_GATE_*` only re-exported by the dead barrel |
| `task/index.ts` | 5 | `TaskRegistry` consumers import `task/registry`, `task/schema` and `task/ac-verification-hook` directly |
| `text-stream.ts` | 70 | `openUtf8` / `openDecoded` / `withFallback` / `InvalidUtf8Error` have zero references; only the docstring mentions an intended caller |

Dead exported symbols removed from live modules (no behavioural edit, no live
caller):

- `blocked-tools.ts` — `listBlockers` (`/blockers` command does not exist).
- `plan-followup.ts` — `PlanFollowup.PLAN_PREFIX`.
- `phase-cost.ts` — `PHASES`.
- `phase-cost-store.ts` — `snapshotPhaseCost`, `phaseCostDir`, `phaseCostExists`.
- `session-metrics.ts` — `getAggregatedMetrics`.
- `scheduler/job-executor.ts` — `backgroundJobID` (the comment claimed `/schedule
  cancel` uses it; no caller remains).
- `scheduler/cron.ts` — `formatInstant`.
- `voice/vocabulary.ts` — `clearVocabularyCache`.
- `review/senior-review.ts` — `isSeniorCategory`, `SeniorReviewCategory`.
- `review/over-engineering.ts` — `OverEngineeringCategory`.
- `provider/models-snapshot.ts` — `loadModelsSnapshot` wrapper (tests use
  `loadModelsSnapshotFrom`).
- `server/httpapi/groups/session-import.ts` — `SessionImportPayloads` (the
  endpoint schemas themselves are still used).
- `server/httpapi/groups/background-process.ts` — `SessionParams`.
- `roadmap/backlog-import.ts` — `BACKLOG_FINISHED`, `BACKLOG_README`.
- `task/ac-verification-hook.ts` — `AC_VERIFY_MAX_REACT`.
- `task/registry.ts` — `TaskRegistry.ensureTables`.
- `components/nocowboy-bars.tsx` — `setScreenFromModule` and its now-unused
  `globalSetScreen` slot.

## Kept as ambiguous

- `backport/ledger.ts` — imported by the repo-root `scripts/backport-ledger.ts`;
  live. `backport-ledger.json` still names the deleted `sandbox.ts` as the
  contract for the curated `T0.4-sandbox-confinement-tail` entry (`status: n/a`).
  The validator does not check path existence; updating curated ledger metadata
  is outside this deletion-only item.
- `session/boundary.ts`, `session/checkpoint-context.ts`,
  `session/checkpoint-progress-reconcile.ts`, `session/checkpoint-retry.ts` —
  the import scan found no importers, but `session/*` is explicitly out of scope,
  so they stay for the session task to decide.
- `indexing-worker.ts`, `session-export/worker.ts` — no static importer; they are
  worker entrypoints referenced by literal path in `script/build.ts`.
- Anything reachable through a string registry, `readdir` loader, dynamic import
  or the CLI command table was kept by rule.

## Ghost `nocowboy_change` markers

`grep -rn "nocowboy_change" packages/opencode/src/nocowboy/` found **45**
markers in 28 files, not 30 — the code moved since the cleanup map was written.

**Removed: 20 markers in 14 files** outside the out-of-scope directories:
`blocked-tools.ts`, `server/server.ts`, `provider-balance.ts`, `agent/index.ts`,
`workflows-migrator.ts`, `components/nocowboy-bars.tsx`,
`review/local-review.txt`, `review/local-review-uncommitted.txt`,
`docs/migration.md` (2), `skills/nocowboy-config.md` (2), `bootstrap.ts` (2),
`config-validation.ts`, `cli/setup.ts`, `provider/provider.ts` (2).
Where the marker prefixed real documentation, only the marker was stripped and
the explanation kept; in prompt/doc text the stale “TODO: replace with own
service” ghost was removed.

**Retained: 25 markers** — `session/*` (16), `config/*` (8), `tool/*` (1) — because
the item declares those directories out of scope (`NEVER touch`). The remaining
grep output is exactly those directories.

## Gates

- `bun run --cwd packages/opencode typecheck` (`tsgo --noEmit`) — green.
- `bun test` on the affected suites (phase-cost, plan-followup, scheduler cron /
  job-executor, senior-review, over-engineering, models-snapshot, backlog-import,
  AC-verification hook, dev-mode, commands/skills catalog, snapshot, diff-full) —
  166 passed, 1 skipped, 0 failed (167 tests run); task-nesting / task-worktree /
  orchestration — 47 passed, 0 failed.
- `bun test test/cli/tui/headless-render.test.tsx` — headless TUI harness.
