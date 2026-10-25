# Roadmap parallel batches — one isolated worker per item, dispatched in ONE message

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

"Finish the roadmap" implemented items one at a time even though the v1.5
isolation design promised parallel batches. Three independent causes:

1. **The default was sequential.** `/roadmap` stored `parallel: 1`, and the
   palette entry / [FINISH ROADMAP] button send no flags, so every UI-launched
   run was one-by-one.
2. **The conductor protocol was written sequentially.** `autopilot.txt` said
   "One stage per turn" and "Wait for its report"; the only parallel hint
   pointed at background workers, which sit behind
   `NOCOWBOY_EXPERIMENTAL_BACKGROUND_SUBAGENTS` — off by default, the `task`
   schema does not even expose `background`. Meanwhile same-message foreground
   tool calls already run concurrently: the AI SDK executes a step's tool calls
   with `Promise.all` (`executeTools`). The parallelism was there and unused.
3. **The pending audit dropped the worktree paths.** After the first merge of a
   batch, audit #2 is pending while the other items are still in flight — and
   the harness set the whole isolation block to `""`, so the conductor lost the
   exact directories it needed to finish and merge them.

Raising the default also armed a latent hazard: with `--no-isolate` the width
was still computed, so 4 workers would edit the human's working tree at once —
the overwrite isolation exists to prevent. The old default of 1 masked it.

## Design

### Batch width is a goal property with a real default

`DEFAULT_ROADMAP_PARALLEL = 4` and `ROADMAP_PARALLEL_MAX = 8` live in
`session/goal.ts`; `roadmapParallel()` clamps any stored or parsed width
(`0`/negative → 1, `>8` → 8, absent → default). `/roadmap` stores it, resume /
status / re-arm read it, and the harness re-derives it on every continuation —
an old persisted goal without the field gets the default, not a lie.

### One batch per turn

The conductor protocol (`autopilot.txt`) is now: pick up to W independent ready
items, one worktree per item, **all worker `task(...)` calls in ONE assistant
message** (same-message calls run concurrently — that is the mechanism), the
reviewers the same way, then `finish`/merge one item at a time in roadmap
order. "Launch one worker, wait for its report, then the next" is named as the
forbidden sequential fallback. Delegation is mandatory: the conductor
dispatches, gates and merges; workers implement.

### Metadata in the trunk, deliverables in the branch

The conductor marks batched items `in_progress` in the trunk's
`docs/roadmap.json` and does not run `scripts/generate-docs.ts` inside a worktree;
the branch carries code and `docs/features/<id>.md` only. Parallel branches
therefore never fight over the roadmap file at rebase time, and the trunk is
never left dirty by the last merged item.

### Audit-pending continuations keep the in-flight paths

While audit #2 is pending, the harness re-attaches only the `in_progress`
worktrees (never provisions new items) and the isolation block switches to
review-and-merge-only text: review the existing worker results in one message,
re-run a worker only for an item that has none, merge one at a time. The batch
dispatch imperative is never emitted under a pending audit — a second worker
in a worktree that already ran is forbidden.

### Parallelism requires isolation

`--no-isolate` forces the sequential path regardless of any stored `--parallel`:
`roadmapWidth()` returns 1 when isolation is off (status, target, resume, live
updates all show the effective width), and the harness dispatches width 1. An
explicit `--parallel N` is still stored and becomes effective when isolation is
re-enabled; `--no-isolate` alone stores nothing so the default batch returns.

## Verification

- `bun test test/nocowboy/goal-command.test.ts` — default 4 stored and carried
  into the first turn; `--parallel 0`/negative floors to 1; `--no-isolate`
  stores nothing and shows effective `parallel: 1`; an explicit width under
  `--no-isolate` is stored but never advertised.
- `bun test test/nocowboy/autopilot.test.ts` — the conductor contract: "Dispatch
  all workers in ONE message", "Do NOT launch one worker, wait for its report",
  "Never merge two items concurrently", no "One stage per turn", no dependency
  on background workers; audit-pending keeps directories and never carries the
  dispatch imperative.
- `bun test test/nocowboy/goal.test.ts` — `roadmapParallel` clamp semantics.
- `bun run scripts/verify-roadmap.ts` — 203/203 features.
