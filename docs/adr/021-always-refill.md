# ADR-021: The slot pool always refills — a resume adopts, never drains-first

**Status:** Accepted (supersedes ADR-019)
**Date:** 2026-11-13
**Related:** `docs/features/harness-slot-pool.md`, ADR-006, commits `4055942832`, `df31555424`, `4a55afa243`

## Context

ADR-019 added a resume barrier: a run armed with inherited in-flight work granted
no new claim until that work drained. The barrier was written for a PM4 incident
whose concrete failures were two reporting/booking bugs, not the refill itself:

- the continuation derived "in progress" from the roadmap status column (which
  keeps an in-flight item `planned` until merge) and printed "Nothing is in
  progress" over a full pool — fixed independently by taking `pool.active` as the
  in-flight set;
- `worktree abort` never released its claim, and a claim that never became work
  was released only by a terminal status — fixed by `reconcileClaims` and the
  abort release.

What the barrier actually did was block the fill while any inherited id was in
flight. That contradicts the pool's purpose (ADR-006): a parallel run keeps the
width full, and a merge frees its slot for the next ready item. Under the barrier
a resumed run with 3 inherited items idled 5 slots until all three landed.

Adoption already makes the barrier redundant for its stated goal: a claim adopts
an open worktree, an `in_progress` or an `in_review` row, and the fill loop skips
an already-claimed id (`claims.has(id)`), so a resume can never claim the same
item twice. The width cap is the parallel limit.

## Decision

**Remove the resume barrier. The pool always refills to width.**

1. On every step `planSlots` releases terminal claims, releases claims with no
   work evidence (complete worktree set known), adopts durable in-flight work,
   then fills the remaining free slots from the admission source up to width.
2. A corrupt `slot-pool.json` degrades to "no claims" and the step adopts the
   worktrees on disk — the durable truth — instead of blocking the fill forever.
   There is no fail-closed marker: dropping an unreadable pool can no longer
   cause the failure it once protected against, because refill is the desired
   behavior and adoption prevents duplicates.
3. The resume/delivery path still reads `pool.active` as the in-flight set and
   states newly-claimed ids apart from resumed work; "Nothing is in progress"
   remains true only for an empty pool.

## Consequences

- A resumed run continues the inherited items AND fills the rest of the width
  from ready items immediately; a merge frees a slot and the next step refills.
- The `barrier` field is removed from `slot-pool.json` (still version 1). An
  older binary reading a new file sees "no barrier" and fills — now the correct
  behavior — so a downgrade is safe.
- `armSlotBarrier` and the resume-barrier tests are deleted. The two real fixes
  from ADR-019 stay: the continuation's in-flight source and the release of
  ghost/evidence-less claims.
- A stuck inherited item no longer idles free slots: it occupies its one slot and
  the run fills around it. A genuinely stuck item is the stall-guard / escalation
  path's job, unchanged.

## Verification

- `packages/opencode/test/nocowboy/slot-pool.test.ts` — "resume adopts and
  refills": five inherited worktrees, no `in_progress` row, width 8, three ready
  items → active 8, the three new claimed, no id claimed twice; "never claims an
  id that is already in flight"; "refills a freed slot on the next step after a
  merge"; "a corrupt pool file degrades to adoption and refill" (a torn file and
  a legacy file carrying the removed `barrier` field).
- `packages/opencode/test/nocowboy/autopilot.test.ts` — the continuation over a
  full pool never prints "Nothing is in progress" and states resumed vs
  newly-claimed ids apart.
- `packages/opencode/test/nocowboy/worktree-tool.test.ts` — abort releases its
  claim and records `abandoned`.
