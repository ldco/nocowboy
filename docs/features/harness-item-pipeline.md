# Harness item pipeline

> Release v1.26.5. The harness owns each roadmap item's stages. A fast item is
> reviewed and merged while a slow neighbour is still working: the batch stays
> the selection + concurrency-width mechanism, never a review barrier.

## What changed

- **`packages/opencode/src/nocowboy/roadmap/item-pipeline.ts` (new)** — the
  per-item state machine and its harness driver.
  - `advance()` is a pure transition: `working → reviewing → merging → merged`,
    with `rejected` (fix cycle) and `blocked` (review budget exhausted). A
    verdict is consumed once (`lastVerdictAt`), so re-reading the staging file
    while a worker fixes the item never recounts a cycle.
  - `drive()` reads durable facts only — roadmap status, worktree, the worker
    task record, the staged `review_verdict` section — and performs the two
    roadmap writes the harness owns: `in_review` when a worker finished
    (`markFeatureInReview`, through the injected `review`, which also commits
    the worktree and the metadata) and `blocked` after the second rejected
    review (`markFeatureBlocked`). It never polls a subagent.
  - `pipelineReadiness()` / `readPipelineReadiness()` — the activation gate:
    `harness-merge-queue-default` and `harness-auto-merge-on-pass` must both be
    `done` (the finished archive counts). Otherwise `drive()` does nothing.
  - `admit()` — a finished worker frees its provider slot; reviewers are bounded
    by the same width W, so the number of concurrent agents never exceeds W.
  - `digestPipelineEvents()` — compact conductor events: `review ready`,
    `resumed` (with findings and the same worker/reviewer `task_id`s), `blocked`
    (exact finding), `conflict`; a merge is only a report line.
- **`packages/opencode/src/nocowboy/roadmap/archive.ts`** — new
  `markFeatureBlocked(root, id, finding)`: the deterministic end of the review
  budget. Idempotent, refuses to downgrade merged/done work, records the finding
  in the feature's review trail.
- **`packages/opencode/src/session/prompt.ts`** — at the model step boundary the
  harness runs `ItemPipeline.drive()`. A finished worker's item enters review
  immediately; only exceptions are injected as text. A manager never polls the
  roadmap or the worktrees to discover stages.
- **`packages/opencode/src/nocowboy/autopilot/autopilot.txt`** — removed the
  "review the whole batch in ONE message" barrier. The protocol now says: review
  each item as its worker finishes; per-item review is not an integration
  review; cross-item protection is `depends_on` + serialized rebase/merge +
  merge queue (stack verification + bisection) + merge gate + level-A verify +
  audit #2; semantic batch review is 1.27.0 (`audit-batch-review`); the review
  budget is two cycles, then `blocked` with the exact finding.
- **`packages/opencode/src/agent/prompt/auto.txt` / `auto.ru.txt`** — the same
  contract in both dispatcher prompts (EN/RU), so the language switch cannot
  reintroduce the barrier.

## Why the activation order is a correctness rule

Merging an approved item immediately is only valid on top of the merge queue.
Consider B reviewed at tree `B0+B`; A then merges real code; a single-item
`finish` now sees `B0+A+B` and calls the verdict stale. The queue verifies the
rebase stack first and only then re-anchors B's already-APPROVED verdict onto the
verified tree. That is exactly the stale-review scenario asserted in
`test/nocowboy/item-pipeline.test.ts`: single-item finish requires a re-review,
while `finishQueue(..., reanchor: true)` merges the same verdict.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| 1. Fast A is reviewed and merged while slow B still works; A does not wait for B | `item-pipeline.test.ts` → "reviews and merges A while B is still working": only A is moved to `in_review`, its APPROVED verdict merges it through the queue, B's status stays `in_progress` and its file never reaches the trunk. The digest proves a merge is a report line, not a batch wait. |
| 2. Reviewer runs in the item worktree; `review_verdict` is bound to that tree; approve without a current verdict refuses | `item-pipeline.test.ts` → "refuses approve without a current verdict and accepts one for the reviewed tree": `approve` refuses with `no review verdict`; after a verdict for the current tree it passes; after the worker commits new code `approve` refuses with `stale review`, and the pipeline does not enter `merging`. The existing `task-worktree.test.ts` "merge proof gates" cases remain green. |
| 3. The same worker/reviewer is resumed by `task_id`; two review cycles remain | `item-pipeline.test.ts` → "resumes by task_id and blocks after the second rejected review": state records `ses_worker_a` / `ses_reviewer_a`, the resumed event names both, `shouldResumeRecorded` returns true for each, cycle 1 resumes and cycle 2 sets the roadmap to `blocked` with the exact AC finding; a later step does not recount the verdict. |
| 4. The conductor does not poll; it receives an event and intervenes only on an exception | `item-pipeline-contract.test.ts` asserts "Do not poll worktree or roadmap status", "intervenes only on an exception", "The harness owns each item's pipeline". `digestPipelineEvents` returns empty text for `merged` and actionable text for `resumed` / `blocked` / `conflict`. |
| 5. Never more than W items in flight; provider and local resources are bounded | `item-pipeline.test.ts` → "admits only the room left after the workers still running" and "moves at most W finished items into review in one step" (width 1 admits one of two finished workers; width 2 admits the second). `admit()` counts in-flight stages and lets a finished candidate free its own slot. |
| 6. EN/RU prompt contract tests fix the absence of the whole-batch review barrier and of "joint review" as an integration guarantee | `item-pipeline-contract.test.ts`: conductor cannot contain "Review the whole batch in ONE message"; both `auto.txt` and `auto.ru.txt` carry the per-item contract, the cross-item guarantees, the 1.27.0 split and the W cap; the RU prompt is checked for «joint review» negation. |
| 7. The pipeline does not activate until merge-queue + auto-merge are green; otherwise the stale-review test fails | `item-pipeline.test.ts` → "activation gate": `drive()` refuses with `ready: false` and the missing ids when a prerequisite is not done, and reads the finished archive as part of the ledger. The stale pair proves the ordering: single-item `finish` fails with `stale review`, while queue `finishQueue(..., reanchor: true)` merges B. |

## Verification (this worktree)

```
cd packages/opencode
bun test test/nocowboy/item-pipeline.test.ts test/nocowboy/item-pipeline-contract.test.ts \
  test/nocowboy/autopilot.test.ts test/nocowboy/roadmap-merge-queue.test.ts \
  test/nocowboy/auto-merge-on-pass.test.ts test/nocowboy/task-worktree.test.ts \
  test/nocowboy/worker-session.test.ts test/nocowboy/agent-prompts.test.ts \
  test/nocowboy/worktree-tool.test.ts test/nocowboy/worker-sandbox.test.ts
# 251 pass, 0 fail, 1500 expect() calls

bun run typecheck      # 14 successful, 14 total (root turbo)
bun scripts/quality-ratchet.ts   # ✅ quality ratchet passed (empty catches 0; no metric grew)
bun scripts/graph-audit.ts       # ✅ graph audit passed: no new findings
```

## Notes

- The pipeline is a derived cache: its state lives under
  `.nocowboy/worktrees/.sessions/<id>.pipeline.json` (git-excluded). The source
  of truth stays the roadmap and the merge proof; the driver rebuilds state from
  them.
- The review budget is per attempt. A human re-opening a `blocked` item (status
  back to `in_progress`) gets a fresh budget; the old rejected verdict stays
  deduped until a new one is written.
- Cross-item (semantic) review of the combined diff is not this stage. It is
  1.27.0, `audit-batch-review`; this pipeline neither replaces nor imitates it.
- The two-cycle budget here is the fix + re-review loop. It is separate from
  `review-quality.ts`, which samples APPROVED verdicts for an adversarial
  re-review by a different model and records reviewer precision; the pipeline
  does not duplicate that machinery.
