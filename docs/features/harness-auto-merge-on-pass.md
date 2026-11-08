# Harness auto merge on PASS

> Release v1.26.5. An APPROVED reviewer verdict enqueues the item into the
> global merge queue and starts the merge inside the same tool call — no model
> turn between "review passed" and "merge started".

## What changed

The conductor used to spend one turn per item (`worktree(action="approve")`)
and the harness merged at the next turn boundary. In a batch of four that was
four turns of pure waiting after every review had already finished.

Now the verdict is the trigger:

- **`packages/opencode/src/nocowboy/roadmap/auto-merge.ts` (new)** — the
  durable global merge queue and its drain.
  - `applyVerdict` is the single entry point: `APPROVED` → `enqueueApproved`
    (append to the queue, then drain it), `REJECTED` → `recordRejection`
    (findings recorded, queue entry removed, nothing merged).
  - The queue is a JSON file under `.nocowboy/worktrees/.sessions/`
    (git-excluded), with two mkdir locks: a **state** lock for atomic
    read/modify/write of the queue and events, and a **drain** lock held for the
    whole merge so two items never merge concurrently. A lock whose owner pid is
    provably dead (or older than the safety TTL) is stolen, so a crash cannot
    wedge the queue.
  - The drain pops head-first, re-validates the reviewer's verdict against the
    **current** worktree tree, then runs `finishQueue(..., reanchor: true)`.
    A conflict / audit failure / blocked item stops the drain and keeps the
    worktree; there is no force-merge path anywhere in this code.
  - Every drain writes durable events; the conductor consumes them at its turn
    boundary (`takeMergeEvents` + `digestEvents`): a successful merge is a
    report line (it only bumps the goal's merged counter), while a conflict,
    audit failure, blocked item, rejection or stale verdict becomes an
    actionable message.
- **`packages/opencode/src/tool/review_verdict.ts`** — after writing the
  reviewer's structured verdict it calls `applyVerdict` in the same tool call,
  so the merge starts with no conductor turn. The tool output now reports the
  merge result (merged at `<sha>`, queued, stopped with conflicted files, or
  refused as stale) and the findings for a REJECTED verdict.
- **`packages/opencode/src/nocowboy/roadmap/task-worktree.ts`**
  - new `currentReview(root, id)` export: the same gate `finish` uses, exposed
    so the queue rejects a stale/REJECTED verdict **before** taking the merge
    lock;
  - `FinishQueueInput.reanchor`: queue semantics for a single id. After a
    **clean** rebase onto a trunk that moved since the review, the already
    APPROVED verdict is re-anchored to the tree that will merge (the branch's
    own patch is preserved — `prepareStack`/`reanchorReview`). The plain
    single-item `finish` path stays strict: a code drift there still requires a
    re-review. This is what lets two approved items merge serially when the
    second was reviewed before the first landed.
  - a single-branch `finishQueue` now returns `sha` and the audit #1 report, so
    the queue can report the merge proof.
- **`packages/opencode/src/session/prompt.ts`** — at the conductor's turn
  boundary the harness drains a queue left pending by a crash (short wait, so a
  merge in flight is not stalled), consumes the durable events, bumps the goal
  merged counter, and injects a message only for exceptions.
- **`packages/opencode/src/nocowboy/tool/worktree.ts`** / **`autopilot.txt`** —
  the protocol now says the APPROVED verdict merges itself; `approve`/`finish`
  are fallbacks for a conflict, an auto-merge failure or a legacy verdict.

## How each acceptance criterion is met

| AC | Implementation | Proof |
|----|----------------|-------|
| APPROVED for the current tree merges with no model turn in between | `review_verdict` calls `applyVerdict` synchronously in the same tool call; `enqueueApproved` appends and drains | `auto-merge-on-pass.test.ts` › "merges two consecutive APPROVED verdicts serially" |
| Merge order = queue order; two items never merge concurrently | durable FIFO queue + drain lock held for the whole merge; the drain pops head-first | "drains a pre-filled queue in FIFO order" (queue order b,a,c ⇒ trunk order b,a,c) and "never merges two items concurrently: simultaneous approvals both land once" |
| Stale verdict rejected; re-review required | drain re-runs `currentReview` (verdict tree == current worktree tree) before every merge; `finish`'s own gate is unchanged | "rejects a stale verdict, requires re-review, and does not block the queue" |
| Conflict keeps the worktree, lists files, force-merge impossible | `finish`/`prepareStack` abort on conflict, keep worktree+branch, return `conflicts`; the drain stops the queue | "stops the queue, keeps the worktree, lists the files and never force-merges" |
| Audit #1 runs; audit #2 is the final gate | `finish` (inside `finishQueue`) runs `evaluateMergeAudit` and writes the merge artifact; the item stops at `merged`, never `done` | "runs audit #1 inside the merge and stops at merged, not done" |
| Tests: two APPROVED merge serially, REJECTED does not merge, stale rejected | the new test file below | 10 passing tests |

## Verification

Run from `packages/opencode`:

```
bun test test/nocowboy/auto-merge-on-pass.test.ts
```

Result:

```
test/nocowboy/auto-merge-on-pass.test.ts:

 10 pass
 0 fail
 96 expect() calls
Ran 10 tests across 1 file.
```

Regression suites (same command shape):

```
bun test test/nocowboy/task-worktree.test.ts \
         test/nocowboy/roadmap-merge-queue.test.ts \
         test/nocowboy/worktree-tool.test.ts \
         test/nocowboy/autopilot.test.ts
bun test test/nocowboy/roadmap-lifecycle.e2e.test.ts
```

Results: `160 pass, 0 fail` across the four suites; `2 pass, 0 fail` for the
lifecycle e2e.

The isolated runner (one process per file) over the same set plus the new file:

```
bun run test auto-merge-on-pass task-worktree roadmap-merge-queue worktree-tool autopilot roadmap-lifecycle
```

Result: `8 files | 8 passed | 0 failed | 0 flaky | 11.7s` — including
`auto-merge-on-pass.test.ts` (4.2s, all 10 tests).

Typecheck from the repo root:

```
bun run typecheck
```

Result: `Tasks: 14 successful, 14 total` (turbo, `tsgo --noEmit`).

## Notes

- Batch stack verification with a real verifier (one run for the whole stack,
  prefix bisection on red) is `harness-merge-queue-default`; this item makes the
  queue the default path for a PASS and gives it durable state, serialisation,
  re-anchoring and conductor events.
- `applyVerdict` blocks the reviewer's tool call for the duration of the merge.
  That is the serialisation: a second reviewer waits for the queue instead of
  merging concurrently.
