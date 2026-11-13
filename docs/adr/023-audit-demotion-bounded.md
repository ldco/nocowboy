# ADR-023: Audit demotion is pool-bounded, its evidence is durable, and promotion closes the task

**Status:** Accepted
**Date:** 2026-11-13
**Related:** ADR-006, ADR-021, ADR-022; commits `a47936e119` (batch-review), `1b64605baa` (completion wave), `7a5b4f51e1` (always refill)
**Files:** `packages/opencode/src/nocowboy/roadmap/{audit,archive,slot-pool,task-link,task-worktree}.ts`, `packages/opencode/src/nocowboy/session/autopilot.ts`, `packages/opencode/src/cli/cmd/roadmap.ts`

## Context

PM4 incident, 2026-11-13: `docs/roadmap.json` showed `in_progress 28` with a pool width of 8; only 3 of those rows had a live worktree. A resume drained nothing and started nothing.

The causal chain:

1. The promotion gate required a per-item `batch-review` verdict from `.nocowboy/audit/batch-review.json`, a gitignored file that any trunk clean wipes. The file was absent; 30 of 38 merged rows could prove no verdict — those merged before the gate existed (`a47936e119`, 10 Nov) could never have one.
2. The completion wave settled every failing merged row as `in_progress` (`archive.ts` `settleReviews`), immediately, 30 rows in one run (`b0c75790` … `da4863bc`).
3. `Autopilot.poolBatch` adopted every `in_progress`/`in_review` row as in-flight (`slot-pool.ts:270-280`), then capped at the width (`:289-290`). 28 adopted claims > width 8 → `free = 0` → the refill introduced by ADR-021 could never run again.
4. The run kept provisioning worktrees for already-merged items; 17 rows had no worktree at all, so nothing could finish them.

A separate defect: 32 NUTAUSIK tasks stayed `active` in a project whose roadmap had zero active features (351 archived). `task-link.ts` only linked and started tasks; nothing closed them on promotion.

## Decision

**D1. Evidence is durable and per-item.** The batch-review verdict is recorded on the roadmap row (`review.batch`), committed with the plan. `.nocowboy/audit/` remains a local cache, never the promotion source of truth. A merge without a gate records an explicit `waived` entry — a recorded fact, not a silent pass. A row accepted by the audit but carrying no verdict is **held** (stays `merged`), never demoted, and names the repair command.

**D2. Demotion is pool-bounded.** A failing merged item stays `merged` with `review.audit.ok=false`. `RoadmapSummary.rework` schedules it through the pool; only a claim provisions a worktree. The single exception is a **false merge** (`merged_sha` not in the trunk, or no complete merge proof): the work is genuinely undone and re-enters the queue as `planned` — never as a status row with no worktree. Invariant: roadmap `in_progress` cannot exceed the width.

**D3. A status row without a worktree is not in-flight** when the complete worktree set is known (`poolBatch({ worktreeEvidence: true })`), so a ghost row can never consume a slot.

**D4. Promotion closes the linked task; a re-opened feature re-activates it.** A memory outage is a warning, never a failed promotion.

**D5. Repair is a command with proof.** `roadmap waive-batch`, `roadmap repair-inflight` and `roadmap close-tasks` are dry-run by default and print the trunk proof (`git merge-base --is-ancestor`) they used. No hand edits of `docs/roadmap.json`.

## Options considered (D1)

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Keep the untracked ledger (status quo) | local, silent in git | not durable; pre-gate merges are permanently unprovable; wiped by a clean/reset | rejected |
| Verdict on the roadmap row (committed) | durable, per-item, survives a clean; legacy rows are held with a named repair | extends the row schema | **chosen** |
| A separate tracked `docs/attestations/batch-review.json` | durable, row schema untouched | a second source of truth next to the roadmap | fallback, not chosen |

## Consequences

- A resume fills all slots after any number of audit cycles; ghost rows cannot freeze the pool.
- Pre-gate merged work reaches `done` through one explicit waiver command, not by weakening the gate.
- The board follows the roadmap: promoting a feature closes its task, re-opening one reactivates it.
- `in_progress` > width is now a bug with a regression test, not an accepted state.

## Verification

- `test/nocowboy/archive.test.ts` — a failed verdict keeps `merged` (and the ticket in `finished/`); a false merge re-enters as `planned`; `recordBatchVerdict` round-trips and proves promotion without a ledger; `requeueFeature`.
- `test/nocowboy/slot-pool.test.ts` — 28 ghost `in_review` rows + width 8 claim the 8 fresh items (no ghost adopted); 28 ghost `in_progress` rows stay bounded; `rework` leads `batch()`.
- `test/nocowboy/roadmap/roadmap-task-link.test.ts` — promotion closes the linked task, reopen reactivates it, the bulk close touches only done features.
- `test/nocowboy/roadmap-audit-tool.test.ts`, `roadmap-checklist.test.ts`, `review-quality-audit.test.ts`, `worktree-tool.test.ts`, `roadmap-lifecycle.e2e.test.ts` — the lifecycle and formatting follow the new contract.
- `bun run typecheck`.
