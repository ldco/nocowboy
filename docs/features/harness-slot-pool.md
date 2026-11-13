# Harness slot pool

> Release v1.26.5. A roadmap run is a durable pool of W slots, not a sequence of
> waves. The moment an item is merged (or blocked/abandoned) its slot is
> released and the next ready item in roadmap order is claimed — without waiting
> for the rest of the wave and without waiting for audit #2.

## What changed

- **`packages/opencode/src/nocowboy/roadmap/slot-pool.ts` (new)** — the durable
  concurrency view of a run.
  - `planSlots()` is a pure transition (fake clock, no I/O). One step:
    1. releases every claim whose item reached `merged`/`done`/`blocked`/
       `abandoned`/`removed`/`cancelled` (or was removed from the roadmap) and
       records the exact outcome + reason;
    2. adopts durable in-flight work (`in_progress` rows, open worktrees) so a
       restart never claims it twice;
    3. fills the remaining free slots from the admission source, in roadmap
       order, capped by W, re-checking `depends_on` against the satisfied set.
  - `stepSlots()` reads the pool, applies the transition and writes it back
    atomically. State: `.nocowboy/worktrees/.sessions/slot-pool.json` (derived
    run state, git-excluded; the roadmap and the merge proof stay the truth).
  - Release history is bounded (`SLOT_RELEASE_HISTORY`, 200) and a corrupt file
    is "no record" — the next step adopts work in flight from the roadmap and
    the worktrees instead of silently double-claiming.
- **`packages/opencode/src/nocowboy/session/autopilot.ts`** —
  - `Autopilot.poolBatch()`: one pool step bound to the run. It builds the
    status map from the whole roadmap order (so a claim promoted to `done` by
    audit #2 releases its slot), passes `Autopilot.batch()` as the admission
    source (the existing selector stays the only decider of WHICH item is
    ready), adopts `in_progress` rows and existing worktrees, and records the
    exact blocked reason (the roadmap's `BLOCKED at …` note first, unmet
    dependencies otherwise).
  - `RoadmapSummary` gains `order` (deterministic claim order), `satisfied`
    (done + audited merged), `statuses` (each row's normalized status) and
    `notes` (each row's recorded reason). `summaryStatus` returns the row's own
    status first, so `abandoned`/`cancelled`/`removed` reach the release table;
    deriving status from the active buckets alone classifies them as `planned`
    and leaks their slots forever. The recorded note (a `BLOCKED at …` line or
    the last note line) becomes the release reason.
  - `resumeHandoff()`, `stageInstruction()` and `isolationInstruction()` now say
    "slot pool": a freed slot is refilled at once, audit #2 runs when the pool
    drains, and the conductor starts only the items the continuation named.
- **`packages/opencode/src/session/prompt.ts`** — both places that used to call
  `Autopilot.resumeBatch()` now take `Autopilot.poolBatch(...).active`: the
  turn-boundary continuation (`fill: !auditDue`, so a pending pre-flight audit
  still claims nothing new) and the `/roadmap` arming path. The old batch
  selector API is untouched; it is the admission source.
- **`packages/opencode/src/nocowboy/autopilot/autopilot.txt`** — "One batch per
  turn" became "Slot pool — a freed slot is refilled at once": no wave, no
  "next batch waits for audit #2", no "never start an extra worker because a
  slot freed early". The default width is stated correctly as 8.
- **Tests** — `test/nocowboy/slot-pool.test.ts` (new, 23 cases) plus stale
  wording/summary expectations updated in `test/nocowboy/autopilot.test.ts`.

## Order of operations (why it is a correctness rule)

Releasing happens before filling, so a slot freed by a merge in this step can be
refilled in the same step, in roadmap order. Filling only happens when
`fill !== false`; the audit-due path records releases but grants no new slot.
Adoption never counts as a duplicate claim, and a claim is only granted from the
admission source, so `depends_on` cannot be violated by a scheduler regression —
the pool re-checks it at the one place that grants a slot.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| 1. With 20 ready items and W=8, item 9 starts before items 1–8 are all merged (as soon as a slot frees) | `slot-pool.test.ts` → "starts item 9 before items 1-8 are all merged": first step claims `item-01…item-08`; with only `item-03` merged (1,2,4–8 still `in_progress`) the next step releases `item-03` and claims `item-09`, with `item-04` still active. The real `Autopilot.batch` selector is the admission source; the clock is injected. |
| 2. `depends_on` is never violated; a blocked item frees its slot with a reason | `slot-pool.test.ts` → "never claims a dependent before its prerequisite is done" (only `prereq` is claimed until it is `done`, then `dependent`); "never claims an item whose depends_on is not satisfied" (pure guard even when admission is wrong); "frees a blocked item's slot with its unmet dependencies as the reason" and "frees a blocked item with the recorded blocker instead of a generic reason" (the roadmap's `BLOCKED at …` note is used verbatim); "releases abandoned, cancelled and removed claims and refills the freed slots" (a present row with `abandoned`/`cancelled`/`removed` is not misread as `planned`: all three claims release with their recorded note / status reason and a `planned` candidate receives the slot). |
| 3. Claim order is deterministic (roadmap order); a duplicate claim is impossible after a restart | `slot-pool.test.ts` → "claims only admission entries, in roadmap order, capped by the width", "keeps claims in roadmap order even when the state is shuffled", "dedupes a corrupted state and a repeated admission entry", and "continues from the persisted pool after a restart and never duplicates a claim" (the persisted file has 8 unique claims and the restarted step claims nothing). |
| 4. Restart continues the pool from durable state | `slot-pool.test.ts` → "continues from the persisted pool after a restart…" and "adopts open worktrees and in-progress rows on the first step of a new process"; "treats a corrupt file as no record and recovers from worktrees"; "writes atomically and leaves no temporary file behind". |
| 5. Audit #2 covers every merge before `done`; no item becomes `done` before the audit | `slot-pool.test.ts` → "does not promote a merge: the pool releases it as merged, audit #2 owns done" (release outcome is `merged`; `roadmapComplete`/`runShouldEnd` stay false while a merge is unaudited), "defers audit #2 while work is ready and runs it when the pool drains", "lets the run end only after the audit promoted every merged row", "does not claim while audit #2 is pending, and still releases finished work". The pool writes no roadmap status; promotion stays in `roadmap/audit.ts`. Existing `roadmap-audit-tool.test.ts` and `roadmap-audit-scope.test.ts` remain green. |
| 6. Tests: synthetic 20 items with a fake clock; slot release; restart | The cases above plus "releases a merged claim with the merge reason and refills its slot", "releases a claim whose item was removed from the roadmap" and "bounds the release history and clamps a useless width to one". `slot-pool.test.ts` has 23 cases; all use the injected clock and tmp dirs (no sleeps). |

## Verification (this worktree)

```
cd packages/opencode
bun test test/nocowboy/slot-pool.test.ts test/nocowboy/autopilot.test.ts \
  test/nocowboy/item-pipeline.test.ts test/nocowboy/item-pipeline-contract.test.ts \
  test/nocowboy/roadmap-merge-queue.test.ts test/nocowboy/roadmap/width-benchmark.test.ts \
  test/nocowboy/roadmap-audit-tool.test.ts
# 217 pass, 0 fail, 1375 expect() calls

bun run typecheck                 # root turbo: 14 successful, 14 total
bun scripts/quality-ratchet.ts    # ✅ quality ratchet passed (empty catches 0; no metric grew)
bun scripts/graph-audit.ts        # ✅ graph audit passed: no new findings
```

## Notes

- `resumeBatch()` was removed: both production call sites moved to
  `poolBatch()` and keeping two resume implementations invites drift. The
  adoption tests in `slot-pool.test.ts` cover the interrupted-worktree case.
- The pool is per project, like the workspace lease: one conductor writes it
  (`stepSlots` is the only writer), and it is derived state — deleting the file
  loses nothing but the claim timestamps, because the next step adopts the
  work in flight from `in_progress` rows and open worktrees.
- Lowering `--parallel` mid-run never revokes a claim: existing claims finish;
  new slots are only granted below the new width.
- A blocked item releases its slot and, following the existing blocked policy,
  only the ready items that unblock it may be claimed meanwhile.
- This is scheduling only. Merges remain serialized in the merge queue, and
  audit #2 remains the only transition from `merged` to `done`.

## Resume adopts and refills (ADR-020, supersedes ADR-019)

A resume must not idle the pool. The previous barrier (ADR-019) blocked the fill
while any inherited item was in flight, so a run resumed with 3 open items left
5 slots empty until they drained. That contradicts the pool's purpose: a merge
frees a slot for the next ready item, always.

- **Adoption, not a gate.** Open task worktrees plus `in_progress`/`in_review`
  rows are adopted as claims; the fill loop skips an already-claimed id, so a
  resume can never claim the same item twice. The remaining free slots are
  filled from the ready items **immediately**, up to the width.
- **A merge still frees its slot immediately** (`releaseClaim`), and the next
  step refills it.
- **A corrupt pool file degrades to adoption + refill.** The worktrees on disk
  are the durable truth; a torn file never parks the pool in a permanent
  no-claim state. The `barrier` field is gone (still version 1); an older binary
  reading the file sees "no barrier" and fills, which is the correct behavior.
- The continuation takes the pool's active claims as "work in flight" and states
  newly claimed ids apart from resumed work, so it cannot report "Nothing is in
  progress" over a full pool.
- `worktree abort` releases its claim (outcome `abandoned`), and with a known
  worktree set a claim that never became work is released instead of holding a
  slot forever.

Tests: `slot-pool.test.ts` "resume adopts and refills" (five inherited worktrees,
width 8 → the other three claimed now; an in-flight id never claimed twice; a
merge refills on the next step) and "a corrupt pool file degrades to adoption and
refill"; "evidence-less claims"; `autopilot.test.ts` "names work in flight when
the roadmap rows still read `planned`"; `worktree-tool.test.ts` abort case.
