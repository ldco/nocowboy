# Roadmap ↔ NUTAUSIK task link

> Part of v1.23.0. The roadmap says whether work exists; the NUTAUSIK task
> records how it is executed. This document is the human-readable counterpart
> of `packages/nutausik/src/service/task-link.ts`,
> `packages/opencode/src/nocowboy/roadmap/task-link.ts` and the
> `contract/roadmap-task-drift` rule.

## Description

Before this change the project kept two unrelated boards for the same work:
`docs/roadmap.json` (worktree → merge → `roadmap_audit` → done) and NUTAUSIK
tasks (`task_start` → execution → `task_done`). Nothing tied a task to a
roadmap item, so a release could create manual tasks instead of backlog tickets
(incident 2026-11-06), QG-0 could not refuse a task with no roadmap context, and
`roadmap_audit` could not see task evidence.

The link is now machine-readable and one-directional:

- **Roadmap is the source of truth** for whether a feature exists and whether it
  is merged/done.
- **The NUTAUSIK task is execution state** (`planning` → `active` → `review` →
  `done`) plus plan, logs, cost and memory.
- **Exactly one task carries a feature id.** The task slug is derived from the
  feature id (`roadmap-<feature>`), so a repeat start reuses the row instead of
  opening a second board.

## Schema

`packages/nutausik/src/types/index.ts`, `src/backend/schema.ts`:

| column | type | meaning |
|---|---|---|
| `feature_id` | `TEXT NULL` | roadmap feature slug this task executes |
| `kind` | `TEXT NOT NULL DEFAULT 'internal'` | `product` \| `internal` \| `research` |

Only `product` tasks participate in roadmap promotion. `internal` and
`research` are allowed to stand alone: they may omit `feature_id` and are never
counted by the drift rule.

## QG-0 — roadmap context is mandatory for product tasks

`task_start` (`src/service/task.ts`) refuses a `product` task when:

- `feature_id` is `NULL`, or
- the id is not present in `docs/roadmap.json` (or the file is missing/corrupt).

The error names the task, the feature and the roadmap path, and points at the
two legal exits: link a real feature, or create the task with
`kind='internal'` / `kind='research'`. The existing goal + acceptance-criteria
check still runs after the roadmap check.

`task_add` may create a `product` task without a feature; QG-0 is enforced at
start, so planning/importing a task before the roadmap entry exists stays
possible without weakening the gate.

## Auto-link — one task per roadmap item

Callers:

- `worktree start` (`packages/opencode/src/nocowboy/roadmap/task-worktree.ts`)
  links after the worktree is created **or re-attached**;
- `nocowboy roadmap work <id>` (CLI, `src/cli/cmd/roadmap.ts`) is the same call;
- autopilot dispatch starts items through `worktree(action="start")`, so it goes
  through the same path;
- `task_start(feature=<slug>)` and `nutausik_task_link` expose the linker to
  MCP clients.

The linker (`packages/nutausik/src/service/task-link.ts`):

1. validates the feature exists in the active roadmap;
2. computes the deterministic slug
   `roadmap-<feature>` (`sha1` suffix when sanitization changes the id or the
   slug exceeds the schema's 64-char limit);
3. reuses a task already linked to the feature (canonical slug first, then the
   oldest live row) and reports any extra rows as `duplicates`;
4. otherwise creates one `product` task with the feature title as goal and the
   roadmap acceptance criteria rendered into the task's AC field;
5. optionally starts it (QG-0 applies).

A repeat call returns the same row with `created: false`. Existing duplicates
are never deleted; they are reported by the drift rule instead. A project
without `.nutausik/` is left alone — the harness does not invent a database.

The bridge (`packages/opencode/src/nocowboy/roadmap/task-link.ts`) calls the
MCP tool and degrades to a warning when the memory server is unavailable: a
memory outage must not strand valid code work.

## Status projection — task_done never promotes the roadmap

`task_done` updates only the task. Its result always carries
`roadmap_promoted: false` and, for linked tasks, `roadmap_status`. For a feature
that is not `merged`/`done` it adds a warning that only merge + audit #2 promote
the roadmap item.

The roadmap lifecycle is unchanged: `worktree review` → `in_review`,
`worktree approve` → harness `finish` → `merged`, and only a passing
whole-roadmap audit #2 moves the item to `done` and archives it.

## Drift detector

`packages/opencode/src/nocowboy/audit/contract/task-drift.ts`, registered as
`contract/roadmap-task-drift` and run by `bun scripts/contract-audit.ts`:

| drift class | severity | finding |
|---|---|---|
| roadmap `in_progress` with no live task | warning | nobody is executing the item |
| task `done` before the roadmap records a merge | error | the illegitimate second "done" |
| two or more tasks on one feature | error | the second board from the incident |

Task facts are read read-only from `<root>/.nutausik/nutausik.db`. A database
that predates the link schema (no `feature_id`/`kind` columns) or has no linked
tasks is **pre-adoption**: the rule reports nothing, because drift only means
something once a project uses the link. This prevents flagging every legacy
in-progress item, including this feature's own pre-merge state.

## Migration

Migration 39 (`src/backend/migrations/index.ts`):

- adds `feature_id TEXT`;
- adds `kind TEXT NOT NULL DEFAULT 'internal' CHECK(...)`;
- creates `idx_tasks_feature_id`.

Every step is guarded by `PRAGMA table_info`, so re-running the migration is
safe. Existing rows keep all columns; their `kind` becomes `internal` and
`feature_id` stays `NULL` — no rows are deleted and nothing is retro-linked.
The index is created by `POST_MIGRATION_SQL` after the migration block, because
`initSchema` executes the current DDL before migrations: an index on a column
that a v38 database does not have yet would fail before the column is added.

## Tests

| file | proves |
|---|---|
| `packages/nutausik/tests/unit/backend/task-link.test.ts` | schema columns and default `internal`; migration preserves rows, marks old tasks internal, re-runs safely; QG-0 rejects missing feature / missing `feature_id` and accepts a real feature and an `internal` task; auto-link creates one row and reuses it; duplicate rows are reported, not multiplied; `task_done` leaves the roadmap unchanged |
| `packages/opencode/test/nocowboy/roadmap/roadmap-task-link.test.ts` | worktree start links exactly one task; repeat start re-attaches and reuses it; `roadmap work` is idempotent; an unadopted project gets no task; `task_start(feature=)` MCP call is idempotent; the three drift fixture classes are findings and the clean fixture is clean |
| `packages/opencode/test/nocowboy/audit/contract/contract.test.ts` | `contract/roadmap-task-drift` is registered, fires on the drift fixture and stays silent on the clean fixture; the real repository stays finding-free |
| `packages/opencode/test/nocowboy/audit/contract/fixtures/roadmap/task-drift{,-clean}` | reviewable JSON fixtures (`docs/roadmap.json` + `tasks.json`); the test materializes the SQLite task DB for the duration of the run |

The public gates are `bun run --cwd packages/nutausik test`,
`bun run --cwd packages/opencode test nocowboy/roadmap`,
`bun run --cwd packages/opencode test nocowboy/audit/contract`,
`bun run typecheck`, `bun scripts/contract-audit.ts` and
`bun scripts/graph-audit.ts` (no new dead exports).

## Re-verification after audit #2

Date: 2026-11-09. Worktree `unify-roadmap-nutausik-task-link`, branch
`task/unify-roadmap-nutausik-task-link`.

### Root cause of the failed audit

The item was returned to `in_progress` by audit #2 because its first `cmd`
directive was written as

```
bun test 'packages/opencode/test/nocowboy/roadmap/roadmap-task-link.test.ts'
```

and ran with the repository root as cwd. At that cwd bun's `[test] root` guard
refuses to scan (`Failed to scan non-existent root directory …/do-not-run-tests-from-root`),
so the directive failed before a single test was collected. Nothing in the
implementation was broken: the tests were never executed. The directive in
`docs/roadmap.json` is now the package-scoped form
`cd packages/opencode && bun test test/nocowboy/roadmap/roadmap-task-link.test.ts`,
which is the form re-run below.

### Environment prerequisites (no tracked change)

This worktree started with no installed dependencies and no `packages/nutausik/dist`,
both gitignored:

- `bun install --frozen-lockfile` → `2694 packages installed`, exit 0
  (lockfile is unchanged relative to the trunk; needed so the tests resolve the
  worktree's own workspace packages instead of the main checkout's).
- `cd packages/nutausik && bun run build` → exit 0, because
  `packages/opencode/src/index.ts:56` imports `@nocowboy/nutausik/mcp`, which
  resolves through the package's built `dist`.

Neither command produces a tracked file: `git status --short` is empty after
both.

### Directives — executed exactly as written, from the worktree root

| directive | result |
|---|---|
| `cd packages/opencode && bun test test/nocowboy/roadmap/roadmap-task-link.test.ts` | **6 pass, 0 fail**, 31 `expect()` calls, 1 file, exit **0** |
| `bun run --cwd packages/nutausik test --run tests/unit/backend/task-link.test.ts` | **1 file passed, 10 tests passed (10)**, vitest 3.2.7, exit **0** |
| `cd packages/opencode && bun run typecheck` (`tsgo --noEmit`) | exit **0**, no output |

Every `file` directive exists (`test -f` all true):
`packages/nutausik/src/service/task-link.ts`,
`packages/nutausik/src/backend/migrations/index.ts`,
`packages/opencode/src/nocowboy/roadmap/task-link.ts`,
`packages/opencode/src/nocowboy/audit/contract/task-drift.ts`,
`docs/features/unify-roadmap-nutausik-task-link.md`.

### AC → assertion map

| AC | source anchor | proving assertion (file:line) |
|---|---|---|
| 1. `feature_id`/`kind` in the schema; idempotent, lossless migration | `packages/nutausik/src/backend/migrations/index.ts:145-157` — both `ALTER TABLE`s are guarded by `if (!hasColumn(db, 'tasks', …))`, `CREATE INDEX IF NOT EXISTS` | `packages/nutausik/tests/unit/backend/task-link.test.ts:49-51` `expect(names).toContain('feature_id')` / `toContain('kind')`; `:79-81` columns exist after `initSchema`; `:83-86` legacy row keeps `title`/`goal`; `:89` `expect(() => runMigrations(db, 38, 39)).not.toThrow()`; `:90` `COUNT(*) … ).n).toBe(1)` |
| 2. QG-0: `product` without a real `feature_id` is refused; `internal` allowed | `packages/nutausik/src/service/task.ts:137-157` — `if (task.kind === 'product')`, then missing-`feature_id` and not-in-roadmap `ServiceError`s | `task-link.test.ts:110-112` throws `/QG-0 BLOCKED: product task 'ghost' links to roadmap feature 'missing-feature'/`; `:116-118` throws `/… 'unlinked' has no feature_id/`; `:122-124` a linked product task starts; `:128-130` an `internal` task starts |
| 3. Starting an item creates exactly one linked task; a repeat call reuses it | `packages/nutausik/src/service/task-link.ts:62-66` deterministic slug + canonical/oldest reuse, `:106-122` the single `crud.taskAdd` | `task-link.test.ts:155-158` `first.created` true, `second.created` false, same slug, `taskListByFeature(be,'item-1')` length 1; end-to-end `roadmap-task-link.test.ts:91` and `:101` `expect(linkedRows(root,'item-1')).toHaveLength(1)` (`:102` `kind === "product"`) |
| 4. `task_done` does not promote the roadmap | `packages/nutausik/src/service/task.ts:281-290` projection block, warning text at `:287`, `:312` `roadmap_promoted: false`, `:313` `roadmap_status` | `task-link.test.ts:202-204` `roadmap_promoted` false, `roadmap_status` `'in_progress'`, warnings contain `'does not promote it'`; `:207` roadmap file still `in_progress`; `:208` task itself is `done` |
| 5. Drift detector catches all three classes | `packages/opencode/src/nocowboy/audit/contract/task-drift.ts:142-166` `roadmap-without-task`, `:168-190` `task-done-without-merge`, `:192-204` `duplicate-tasks` | `roadmap-task-link.test.ts:191-193` `expect(kinds).toContain("roadmap-without-task" / "task-done-without-merge" / "duplicate-tasks")`, `:194` `findings` length 4; fixtures `test/nocowboy/audit/contract/fixtures/roadmap/task-drift{,-clean}` (dir at `:19`); clean case `:199` `toEqual([])` |
| 6. Old tasks become `internal`; no record deleted | `migrations/index.ts:152-155` `ADD COLUMN kind … DEFAULT 'internal'` | `task-link.test.ts:85-86` legacy `kind === 'internal'`, `feature_id === null`; `:90` row count still 1 after the second migration run; `:91-92` row unchanged (`{ kind: 'internal', feature_id: null }`) |
| 7. `nocowboy roadmap work <id>` and `task_start(feature=)` are idempotent | `packages/opencode/src/nocowboy/roadmap/work.ts:11-13` (`roadmapWork` → `start`), `packages/nutausik/src/mcp/handlers.ts:116-131` (`task_start` with `feature` → `linkFeatureTask`) | `roadmap-task-link.test.ts:112-116` two `roadmapWork` calls: both ok, `second.created` false, same slug, one row; `:141-148` two MCP `task_start(feature='item-1')` calls: `first.created`/`first.started` true, `first.status` `'active'`, `first.featureId` `'item-1'`, `second.created`/`second.started` false, same slug, one row |
| 8. `bun run typecheck` and target tests green | — | typecheck exit 0; both directives above exit 0 with 6/6 and 10/10 |

No source file was changed for this re-verification: every AC is already proven
by an existing assertion, and both directives pass unmodified.
