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
