# Roadmap batches honour depends_on — a chain runs sequentially and says so

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

The v1.5.2 parallel batches **never executed**. Measured from the session DB, on
the PuppetMaster4 run (11.9 h, session `ses_e8891ad2`):

- 31 `task` calls, sum of durations 9.91 h, **union of their intervals also
  9.91 h** — zero overlap, and **not one message carried more than one task
  call**. The parallel path was never used.
- 22 `worktree abort` calls, including the SAME phantom item in every cycle: a
  feature with `status: "removed"` counted as actionable, so it was
  re-provisioned forever and the run could never complete.
- Why the conductor aborted: the harness built the batch as
  `actionable.slice(0, parallel)` — the first N rows of the file — while every
  feature in that roadmap declares `depends_on`. The last seven items are a
  chain (`pmsettings → legal ×2 → dev-settings-panel → theme-seeds/env-editor →
  deploy-console`), so most of the four prepared worktrees belonged to work whose
  prerequisites were not done. The conductor refused them, correctly, and worked
  one at a time — while still paying for the batch.

The conductor prompt made it worse: "take the items that are independent of one
another — no shared files, nothing waiting on another item in the batch" asked
the model to re-derive readiness with a heuristic. A heuristic stays
conservative, so the batch always collapsed to one.

## Design

### Readiness comes from the graph, not from file order

`RoadmapSummary.ready` = actionable features whose declared `depends_on` (or the
`dependsOn` alias used by the story schema) are **all `done`**, in roadmap order.
`Autopilot.batch(summary, width)` returns that set, capped by the width.

`removed` and `cancelled` are terminal together with `done`/`blocked`/`abandoned`:
an item taken out of the plan neither blocks completion nor provisions a
worktree, and it disappears from the live indicator.

### Width is a cap, not a promise

A dependency chain has exactly one ready item, and the continuation says
`width 1` instead of "batch of 4": the harness provisions one worktree, not four
that must be aborted. Independent dependents of a completed prerequisite become
ready together and widen the batch by themselves — the only place the width can
pay for itself.

When nothing is ready (a blocked prerequisite, a dependency id that does not
exist, or a cycle) the run falls back to **one** item: a roadmap bug must not
wedge the run, and it must not fan out four doomed worktrees either.

### The conductor takes the harness batch verbatim

`autopilot.txt`: the continuation's `ISOLATED TASK WORKTREES` block **is** the
batch; it already includes any in-flight item. The conductor does not add, drop,
or re-decide items. If it finds a real dependency the roadmap does not declare,
it records it in that item's `depends_on` and stops working on the item — it never
aborts a prepared worktree to "fix" the batch.

## Verification

- `bun test test/nocowboy/autopilot.test.ts` — `ready`/`batch`: only
  `depends_on`-satisfied items, `dependsOn` alias, widening as prerequisites
  complete, blocked prerequisite excluded, cycle falls back to one item, width
  clamp (`0`/negative → 1, above max → max), `removed`/`cancelled` terminal with
  no phantom item or worktree; the conductor contract takes the harness batch.
- `bun run scripts/verify-roadmap.ts` — 204/204 features.
