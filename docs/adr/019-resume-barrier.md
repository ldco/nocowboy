# ADR-019: A resume barrier — inherited work drains before the pool fills

**Status:** Superseded by ADR-020
**Date:** 2026-11-13
**Author:** NoCowboy Engineer (worker)
**Related:** `docs/features/harness-slot-pool.md`, ADR-006, commit `df31555424`

## Context

The slot pool (`nocowboy/roadmap/slot-pool.ts`) treats a merge as a released
slot and immediately claims the next ready item — that is what makes a parallel
run a pool instead of a wave (ADR-006, `df31555424`). At the same time the
harness tells the conductor, in the same continuation:

> RESUME FIRST: continue … Do not start a planned item while this work is open.
> Never start a new roadmap item while an in_progress or in_review item, an
> existing task branch/worktree, or uncommitted item work exists.

Both rules cannot hold when a run is picked up after a crash. Measured in PM4
on 2026-11-13:

- `docs/roadmap.json`: `in_progress: 0`, `in_review: 0`, 5 open task worktrees
  for planned items (r46-00, sec-03, ui-03, ui-04, ui-07).
- `prepareRoadmap` armed the run and `poolBatch` filled to width 8, ensuring
  worktrees for NEW planned items beside the 5 inherited ones. The sidebar read
  "In progress · 5" and the harness kept adding work until 8.
- The continuation derived "in progress" from the roadmap's `in_progress` rows
  (`prepared.roadmap.inProgress`), so it literally rendered *"Nothing is in
  progress. The batch to start now: …"* for a pool with five live worktrees.
- Two claims (`ops-01`, `sec-08`) outlived their worktrees: the conductor called
  `worktree(action="abort")`, which never released the slot. The pool counted
  7 pieces of work while 5 existed, and those ghosts can never drain (their
  status stays `planned`, the only release paths are terminal statuses and
  merge).

## Decision

**1. The resume barrier.** A run is armed with the in-flight work a previous
process left open: open task worktrees plus roadmap `in_progress`/`in_review`
rows. The barrier is durable in `slot-pool.json`, armed once per run
(`goal.createdAt`), and never extended by the run's own claims. While it holds
ids the pool releases and adopts claims as usual but grants no new claim. When
the last inherited id leaves flight the barrier is marked drained and the pool
fills to width again. A run armed with no inherited work is drained at once, so a
clean run keeps the full width from the first step.

**2. Work in flight is the pool, not the status column.** An in-flight item keeps
its roadmap row `planned` until it merges (nothing marks it `in_progress` at
`worktree start`). Therefore `resumeHandoff`, `stageInstruction` and
`continuationText` take the pool's active claims as the in-flight set, and state
newly claimed ids separately. "Nothing is in progress" is only true when the pool
has no active claim.

**3. A slot is released by every exit from flight.** `worktree abort` releases
its claim (outcome `abandoned`). When the caller knows the complete open-worktree
set (`TaskWorktree.status` succeeded, isolation on), a claim with no worktree and
no `in_progress`/`in_review` row is released as never-having-become-work; if the
item is still admissible the same step re-claims it, so the harness provisions a
worktree for it. With an unknown worktree set nothing is released: a wrong guess
would drop live work.

## Consequences

- A resumed run finishes the inherited items first; the width is still 8 for the
  rest of the run, and a merge frees its slot immediately once the barrier is
  drained (`df31555424` unchanged).
- A long stuck inherited item now idles free slots instead of hiding behind new
  work. That is deliberate: the printed resume-first contract wins, and the
  stall guard / escalation path owns a genuinely stuck item.
- `slot-pool.json` gains an optional `barrier` field. An old file without it is
  "no barrier"; an older binary drops the unknown field when it rewrites the
  file, which only means the next delivery re-arms from the worktrees. The file
  stays version 1.
- A barrier that is present but unreadable is **fail-closed**: `parseState` keeps
  the claims and stores the marker `barrier.unknown = true`, `planSlots` treats it
  as open (no new claim, never drained), and only a delivery re-arms it. Dropping
  the state instead would let the next step fill with no gate — the exact
  failure the barrier exists to prevent.
- Ghost claims from before this change are released on the next delivery, because
  the delivery path knows the worktree set.

## Verification

- `packages/opencode/test/nocowboy/slot-pool.test.ts` — "resume barrier —
  inherited work drains before any new claim" (5 worktrees, width 8: claims
  nothing; one merge still gated; drain refills), "evidence-less claims — a claim
  that never became work" (released when worktrees are known, kept when unknown),
  "corrupt barrier — fail closed, never silently ungated" (claims survive, nothing
  new is claimed, the marker round-trips, a delivery re-arms it),
  "records an abandoned claim honestly: an abort is not a merge".
- `packages/opencode/test/nocowboy/autopilot.test.ts` — the continuation names
  the pool's in-flight set when every row reads `planned`, states newly claimed
  ids apart from resumed work, and never says "Nothing is in progress" for a full
  pool.
- `packages/opencode/test/nocowboy/worktree-tool.test.ts` — abort removes the
  claim and records `abandoned`.
