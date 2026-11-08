# Harness multi-runner

> Roadmap item `harness-multi-runner` (v1.26.5, P2).
> Opt-in mode: several interchangeable runner processes share one durable item
> queue, one short trunk writer and one global merge queue. It is **not** N
> independent conductors: the plan still has exactly one writer.

## What changed

### New modules

| Module | Responsibility |
|--------|----------------|
| `packages/opencode/src/nocowboy/workspace/file-lock.ts` | Cross-process directory lock with a dead-pid/boot-id/TTL stale check, a `.reclaim` breaker so one reaper wins, per-process reentrancy (sync inside async), and a heartbeat for long async sections. The directory is the authority; `owner.json` is UI/error metadata only. |
| `packages/opencode/src/nocowboy/roadmap/trunk-lock.ts` | The trunk writer: a lock under `<git-common-dir>/nocowboy-state/locks/trunk.lock`, so every worktree and runner of one repository contends on one file that never dirties the trunk. `trunkLockAvailable` is the workspace-lease presence check. |
| `packages/opencode/src/nocowboy/roadmap/runner-queue.ts` | Durable shared queue under `<git-common-dir>/nocowboy-state/runner-queue`: FIFO items, atomic claim, claim TTL + heartbeat, attempt counters that survive recovery, runner registry, global merge FIFO, expired-claim/dead-runner recovery, read-only status. |
| `packages/opencode/src/nocowboy/roadmap/multi-runner.ts` | Mode resolution (`modeFromConfig`), the presence gate, runner registration/heartbeat (`open`/`close`), claim wrappers, orphan policy (`recover`), and the global merge queue drain followed by audit #2 (`drainMerges`). |

### Integration

- `roadmap/archive.ts` — every roadmap mutator is now one locked read-modify-write
  (`withTrunkLockSync`). Locking only `write` would not stop a lost update: two
  readers would still read before either writes.
- `roadmap/task-worktree.ts` — `finish` and `finishQueue` run their whole
  commit/rebase/merge/metadata transaction under the trunk lock; `reconcile`
  (which can commit repaired roadmap metadata) is serialized too, with a short
  timeout so `worktree status` reports "trunk writer busy" instead of hanging.
- `roadmap/audit.ts` — `run` holds the trunk lock for the audit, so a merge
  cannot land in the middle of the verdict it must be covered by. Reentrant when
  the merge-queue drain already holds it.
- `tool/worktree.ts` — `start` registers the runner and takes the durable item
  claim (a second owner is refused before the worktree is touched); `abort`
  releases it; `queue` enqueues into the one global FIFO and drains it; `status`
  shows the holder of every item, live runners, orphan worktrees and the trunk
  writer.
- `session/prompt.ts` — when the mode is enabled the run does **not** take the
  whole-run workspace lease; it registers as a runner instead. A refused mode
  pauses the run with the reason. Pause/finish/clear unregister the runner.
- `config/config.ts` — new optional `multi_runner` stanza:
  `enabled`, `runner_id`, `lease_ms`, `heartbeat_ms`, `orphan_policy`
  (`keep`/`abort`), `max_runners`.

### Why the modes cannot be mixed

A single coordinator owns the trunk through the workspace lease. Multi-runner
refuses to start while that lease is held, and the prompt path takes the
workspace lease only in single mode. The trunk writer lock is the multi-runner
replacement for the whole-run lease: it is taken only around trunk mutations,
never around worktree work.

## Acceptance criteria → evidence

| AC | Evidence |
|----|----------|
| 1. N runner processes take different items; a claim race never yields a duplicate. | `packages/opencode/test/nocowboy/multi-runner.test.ts` → `never yields a duplicate claim across runner processes`: six real child processes each `hold-next` one claim; all six items are distinct, the set equals the queue, and status shows six **live** claims/holders. Atomicity is one queue lock (`withQueueLock`) around select + write; test processes share only the filesystem. |
| 2. Only one process writes the trunk; `roadmap.json` never loses updates. | Same file → `serializes finish/audit sections across processes` (two child processes write `A-start/A-end` and `B-start/B-end`; the marker file never interleaves) and `never loses a roadmap update under concurrent writers` (six children call `markFeatureInReview` on different features; all six rows end `in_review`). Production evidence: `finish`/`finishQueue`/`audit.run` call `withTrunkLock`; every `archive.ts` mutator is a locked read-modify-write. |
| 3. A killed runner's lease expires, the item returns, its orphan worktree is handled. | Same file → `returns a killed runner's item and aborts its orphan worktree`: a real `git worktree` is created, a child claims it and is SIGKILLed; `MultiRunner.recover({orphanPolicy: "abort"})` releases the item (`released` contains it), removes the directory and the `task/<id>` branch, and the next `claimNext` gets it with `attempt > 1`. `returns an item when the claim TTL expires` covers the clock-only path (live pid, expired TTL). |
| 4. The merge queue is global; audit #2 covers all merges. | Same file → `keeps one FIFO order across runner processes and audits after merging`: one id is enqueued by a child process and one by the parent; the drain receives `["merge-a","merge-b"]` in global order and the recorded call order is `["merge","audit"]`. `merges a queue only once when two runners drain concurrently`: two concurrent drains produce exactly one `finishStack` and one audit. `keeps failure evidence and removes only handled ids` proves a `FAIL <id>` report survives the drain. Production default in `drainMerges` is the real `finishQueue` + `RoadmapAudit.run`. |
| 5. Opt-in only; the default stays one coordinator; the mode cannot be enabled without the workspace lease. | Same file → `is opt-in: the default is one coordinator` (absent/false → `single`), `refuses to enable without the workspace-lease primitive` (non-git dir → `multi_runner_refused`, message names `harness-workspace-lease`), `refuses to start while a single coordinator owns the trunk lease` (real lease holder → refusal; after it stops, `open` succeeds). `modeFromConfig` is called by `tool/worktree.ts` and `session/prompt.ts`; `multi_runner` is optional in `config/config.ts` (default absent). |

## Commands and results

```text
$ cd packages/opencode && bun run test multi-runner.test
[1/1] PASS nocowboy/multi-runner.test.ts (12.6s)
1 files | 1 passed | 0 failed | 0 flaky | 12.6s

$ cd packages/opencode && bun run test task-worktree.test.ts archive.test.ts \
    roadmap-merge-queue.test.ts worktree-tool.test.ts auto-merge-on-pass.test.ts \
    goal-command.test.ts run-autopilot.test.ts item-pipeline
9 files | 9 passed | 0 failed | 0 flaky | 13.4s

$ cd packages/opencode && bun run test roadmap-audit-tool.test.ts roadmap-audit-scope.test.ts \
    audit-command.test.ts roadmap-health.test.ts roadmap-live.test.ts \
    run-auto.test.ts run-control.test.ts autopilot-launch.test.ts worker-session.test.ts
9 files | 9 passed | 0 failed | 0 flaky | 8.4s

$ bun run typecheck            # worktree root
 Tasks:    14 successful, 14 total

$ bun scripts/quality-ratchet.ts
✅ quality ratchet passed

$ bun scripts/graph-audit.ts
new findings: 0
✅ graph audit passed: no new findings
```

## Notes and limits

- The claim queue is a filesystem queue under the shared git dir, not a
  database: it works across worktrees and processes on one machine. Runners on
  different hosts are out of scope (the same rule as the workspace lease).
- `orphan_policy: "keep"` is the default: an expired runner's uncommitted work
  is resumed by the next claim instead of destroyed. `"abort"` uses the same
  `worktree abort` path as the operator, including worker/pipeline state.
- A runner that exits without releasing loses its claim immediately (dead pid,
  same host and boot id). Foreign-host claims fall back to the TTL.
- Multi-runner mode still uses the single coordinator's W slots inside one
  process; it is the scaling step for when W in one process is the ceiling.
- Audit #2 drains after the merge stack in the same trunk section; the queue is
  durable, so a hard stop (conflict) leaves its ids for the next drain.
