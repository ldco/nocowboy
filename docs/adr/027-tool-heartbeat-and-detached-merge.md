# ADR-027: Tool progress is not a stall — detached merge, and a bounded review loop

**Status:** Accepted
**Date:** 2026-11-14
**Supersedes:** — (corrects the interaction of the ADR-013 watchdog with the ADR-021/025 merge path)
**Related:** ADR-013, ADR-021, ADR-024, ADR-025, ADR-026
**Files:** `session/prompt.ts`, `nocowboy/session/watchdog.ts`, `nocowboy/session/tool-deadline.ts`, `tool/task.ts`, `tool/review_verdict.ts`, `nocowboy/roadmap/auto-merge.ts`, `nocowboy/roadmap/worker-session.ts`

## Context

PM4 2026-11-14 wedged ~6 h on `db-03-transaction-gaps`: `stage:"merging"` from 19:34, `merge-queue.json` pending, drain lock held; 20+ reviewer `task` calls aborted at ~360 000 ms. The conductor had one user message and never reached a turn boundary, so the slot pool was never recomputed (3 of 8 slots empty, 11 ready items unclaimed).

**Defect 1 — a running tool was mistaken for a stalled subagent.** `withToolHeartbeat` bounded the keep-alive at `maxMs: stallMs` (180 s), so a tool running longer stopped heartbeating and the stall watchdog (`tool/task.ts`) cancelled the reviewer. A tool with its own deadline is not the runaway case the watchdog exists to catch; that bound is already `ToolDeadline`.

**Defect 2 — the merge was owned by the reviewer's fiber.** `review_verdict` drained synchronously inside its tool call; cancelling the reviewer interrupted the drain mid-verify and orphaned the merge.

**Defect 3 — a watchdog trip did not spend the attempt budget.** `nextTaskRecord` did not increment when the parent signal was aborted, so `resumeDecision` never exhausted and the conductor re-dispatched forever.

## Decision

**D1. The tool heartbeat is bounded by the tool's own deadline.** `toolHeartbeatMaxMs` resolves `ToolDeadline.resolveTimeout(tool, sources)` (> 0) else the stall window (interactive tools). A tool actively executing is progress; its ToolDeadline is the runaway bound. The stall watchdog keeps its ADR-013 meaning: a subagent with NO tool in flight and NO stream events for `stallMs`.

**D2. The verdict records and enqueues; the drain is detached from the reviewer.** `enqueueApproved`/`applyVerdict` accept `drain?: boolean`. Inside a roadmap run `review_verdict` passes `drain:false`: it writes the review section, enqueues, and returns `"queued"`. The harness turn boundary drains (it already consumes merge events) AND carries the cross-item `batch-review` gate the inline drain used, so the multi-item interaction review is not lost — the gate is lazy (a single item, no interaction surface, or a cached verdict spends no token, `wiring.ts:9-13`). Concurrency safety exists: the drain lock detects a dead owner and returns `busy`. A manual review outside a run keeps the inline drain.

**D3. A watchdog trip is a real failed attempt.** `parentAbortExempts(parentAborted, watchdogTripped)` returns `parentAborted && !watchdogTripped`; the task finalizers use it. After `MAX_TASK_ATTEMPTS` trips the record is `interrupted/3`, `resumeDecision` returns `"exhausted"`, and the harness stops re-dispatching — which closes the turn and lets `poolBatch` refill the free slots.

## Consequences

- A legitimately long tool (merge verify, long build/test) no longer cancels its subagent; the tool's own deadline remains the runaway bound.
- Cancelling a reviewer (watchdog/Esc/restart) cannot orphan a merge: the review section and queue entry are durable and the harness drains them at the next step.
- A wedged review loop terminates deterministically and returns control to the turn boundary, the only place the slot pool refills.
- No new config surface; `experimental.tool_timeout_by_tool`/`tool_timeout_ms` bound a tool, `subagent_stall_timeout_ms` bounds a silent subagent.

## Acceptance criteria

1. A tool running longer than `subagentStallTimeoutMs` does not cancel its subagent: `toolHeartbeatMaxMs` returns the tool deadline for effectful tools and the stall window for interactive ones.
2. A subagent with no tool in flight and no events for `stallMs` is still cancelled (no watchdog regression).
3. `applyVerdict(APPROVED, drain:false)` enqueues and leaves the trunk untouched; a following drain merges exactly the reviewed tree.
4. Three watchdog trips record `interrupted/3`, `resumeDecision` returns `"exhausted"`, and no fresh dispatch happens.
5. `bun run typecheck` clean; touched suites green.

## Verification

- `bun run test test/nocowboy/session/watchdog.test.ts test/nocowboy/session/activity.test.ts test/nocowboy/worker-session.test.ts test/nocowboy/auto-merge-on-pass.test.ts test/nocowboy/roadmap-merge-queue.test.ts test/nocowboy/review-verdict-store.test.ts test/tool/task.test.ts test/tool/task-watchdog.test.ts`
- `bun run typecheck` (packages/opencode)
