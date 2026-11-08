# Harness resource governor

> Roadmap item `harness-resource-governor` (v1.26.5, P1).
> Raising parallelism must not become thrashing: one heavy-command semaphore, one
> provider bucket with bounded 429 backoff, isolated e2e environments, process-tree
> cleanup and a run status that names every queue.

## What changed

### New module `packages/opencode/src/nocowboy/governor/`

| File | Responsibility |
|------|----------------|
| `limits.ts` | `GovernorLimits`, defaults (`heavy=4`, `provider=6`, `240/h`, `3` retries, `41_000+200` ports), env overrides and a stable item hash. |
| `semaphore.ts` | FIFO async semaphore with exact wait accounting (`waitMs`, total, longest, recent samples, queue) and abort support. No timers. |
| `heavy.ts` | Heavy-command classification (`test`, `typecheck`, `build`, audit verifiers, Playwright, package-manager scripts) and the process-wide `sharedHeavyGovernor()`. |
| `provider.ts` | Shared provider concurrency cap + hourly token bucket; 429 → exponential backoff with jitter; per-window retry budget; incident records + JSONL sink; wake timer is always cleared/unref'd. |
| `environment.ts` | Per-item e2e lease: cross-process port locks (stale pid reclaimed), private temp dir, private SQLite path, injected env (`PORT`, `DATABASE_URL`, `TMPDIR`, `BASE_URL`, …), refcounted release and forced cleanup. |
| `runtime.ts` | Maps the `governor` config block (snake_case) onto both shared governors. |
| `status.ts` | `renderGovernorStatus()`: occupied heavy slots, heavy queue, provider slots/tokens/cooldown/incidents, e2e leases, load average. |

### Integration

- `roadmap/worktree-runner.ts` — every command is classified; heavy commands acquire a
  slot before spawning, the wait is emitted as `worktree.wait` and recorded into item
  metrics (`kind: "heavy"`). E2E commands receive the item lease environment. The whole
  process group is still killed on cancel/timeout, and the slot is released in `finally`.
- `roadmap/task-worktree.ts` — the context carries item + metrics + governor + limits into
  every command (git probes are not gated; verify/audit commands are), and `finish`/`abort`
  always clean the item's e2e lease in `finally`.
- `session/retry.ts` — a 429 consults the shared provider governor: the sleep is
  `max(existing delay, governor jittered backoff)`, and the shared retry budget turns the
  next attempt into a terminal stop instead of a retry storm.
- `tool/task.ts` — every subagent turn acquires a provider permit (concurrency + hourly
  token); waits are recorded as `kind: "provider"` when a roadmap run is active.
- `roadmap/audit.ts` — the roadmap verifier (audit #2) is a heavy command and shares the
  same K instead of adding one more saturating process.
- `nocowboy/tool/worktree.ts` — applies configured limits and appends the governor report
  to `worktree(action="status")` (including the no-worktree branch).
- `config/config.ts` — new optional `governor` block.
- `roadmap/metrics.ts` — durable `waits[]` per item (redacted labels, capped), a
  `recordWait` sink method, and a `waits` summary (heavy/provider/environment) in the run
  report.

## Configuration (`nocowboy.json`)

```json
{
  "governor": {
    "heavy_concurrency": 4,
    "provider_concurrency": 6,
    "provider_per_hour": 240,
    "provider_max_retries": 3,
    "provider_base_backoff_ms": 1000,
    "provider_max_backoff_ms": 30000,
    "port_range_start": 41000,
    "port_range_size": 200
  }
}
```

Every field is optional; omitted fields fall back to the defaults above. Environment
overrides exist for operators and tests (`NOCOWBOY_HEAVY_CONCURRENCY`,
`NOCOWBOY_PROVIDER_CONCURRENCY`, `NOCOWBOY_PROVIDER_PER_HOUR`,
`NOCOWBOY_PROVIDER_MAX_RETRIES`, `NOCOWBOY_PROVIDER_BASE_BACKOFF_MS`,
`NOCOWBOY_PROVIDER_MAX_BACKOFF_MS`, `NOCOWBOY_E2E_PORT_START`,
`NOCOWBOY_E2E_PORT_SIZE`).

## AC → evidence

| AC | Implementation | Test / evidence |
|----|----------------|-----------------|
| 1. At W=8 no more than K heavy commands run; the rest wait; the wait is recorded. | `semaphore.ts`, `heavy.ts`, `worktree-runner.ts` gate; `metrics.recordWait` persists `kind: "heavy"` with label/ms/at. | `governor/semaphore.test.ts` "never exceeds K with eight concurrent callers"; `governor/heavy.test.ts` "serialises forced-heavy commands and records the wait in item metrics". |
| 2. E2E gets isolated ports/DBs; no cross-run collisions. | `environment.ts` lease per `(root,item)`, cross-process port lock files, private dir + `e2e.sqlite`; `worktree-runner.ts` merges lease env into the command. | `governor/environment.test.ts` (disjoint leases, refcount cleanup, stale-lock reclaim); `governor/cleanup.test.ts` "injects disjoint e2e ports and databases into two real runs". |
| 3. 429 → backoff; retry storm impossible; incident recorded. | `provider.ts` jittered exponential backoff, per-window budget across all sessions, JSONL incident sink; `session/retry.ts` uses the governor and stops on `exhausted`. | `governor/provider.test.ts` (backoff 75/150/300 ms, 4th 429 exhausted, cross-session window, JSONL incident); `governor/provider-retry.test.ts` (policy sleeps 50/100/200 ms then stops; non-429 records no incident). |
| 4. Cancel/finish leaves no orphan child processes or worktrees. | `runCommand` kills the process group on cancel/timeout; `finish`/`abort` call `cleanupEnvironmentForItem` in `finally`; `finish` removes the worktree (existing behaviour). A cancelled worktree is deliberately kept and remains registered/resumable — it is not an orphan. | `governor/cleanup.test.ts` proves the grandchild pid dies after abort and the e2e lease is removed; existing `task-worktree.test.ts` "commits the work, rebases, fast-forward merges, and removes the worktree" and "cancels a hung verification, keeps the worktree and the branch". |
| 5. Status shows slots, heavy queue, provider wait and load. | `status.ts`; wired into `worktree(action="status")`. | `governor/status.test.ts` asserts `heavy commands: 1/1 slots busy, 1 queued`, the queue entry, provider tokens/cooldown/incidents, e2e leases and `load average: 1.25 2.50 0.75`. |

## Verification (raw results)

Implementation commit: `c6fe76528e` (branch `task/harness-resource-governor`).

Targeted tests, isolated runner (from `packages/opencode`):

```
$ bun run test nocowboy/governor
Running 7 test files with concurrency 4
[1/7] PASS nocowboy/governor/environment.test.ts (0.8s)
[2/7] PASS nocowboy/governor/cleanup.test.ts (0.8s)
[3/7] PASS nocowboy/governor/heavy.test.ts (1.0s)
[4/7] PASS nocowboy/governor/provider.test.ts (0.7s)
[5/7] PASS nocowboy/governor/semaphore.test.ts (0.7s)
[6/7] PASS nocowboy/governor/status.test.ts (0.7s)
[7/7] PASS nocowboy/governor/provider-retry.test.ts (3.1s)
7 files | 7 passed | 0 failed | 0 flaky | 3.1s
```

Existing suites touched by the integration (from `packages/opencode`):

```
$ bun test test/nocowboy/governor test/nocowboy/worktree-runner.test.ts \
    test/nocowboy/roadmap/item-metrics.test.ts test/session/retry.test.ts \
    test/nocowboy/task-worktree.test.ts
138 pass
0 fail
634 expect() calls
Ran 138 tests across 11 files. [21.66s]
```

Typecheck (worktree root):

```
$ bun run typecheck
 Tasks:    14 successful, 14 total
  Time:    6.047s
TYPECHECK_EXIT:0
```

Quality ratchet (worktree root):

```
$ bun scripts/quality-ratchet.ts
empty catch blocks: 0 without an explanation (scanned 1)
as-any: 57
non-null-assertion: 402
floating-promise: 15
unawaited-async-call: 27
process-exit: 1
raw-child-process: 13
spawn-without-cleanup: 71
listener-without-removal: 101
timer-without-clear: 69
✅ quality ratchet passed
RATCHET_EXIT:0
```

Graph audit (worktree root):

```
$ bun scripts/graph-audit.ts
new findings: 0
legacy findings (baseline): 880
fixed baseline entries: 9
✅ graph audit passed: no new findings
GRAPH_EXIT:0
```

## Notes and deliberate boundaries

- Heavy classification is conservative but never gates `git`; a commit message that
  mentions "test" cannot wait for a test slot.
- The provider permit is held for a subagent turn (stream + tool work), because that is the
  unit the roadmap attributes to an item; individual HTTP retries inside the turn are
  governed by the shared 429 policy.
- Cancel keeps a registered, resumable worktree on purpose (dropping it would destroy the
  worker's uncommitted code). Its e2e lease, temp DB, ports and child process tree are
  cleaned; only `finish` removes the worktree itself.
- The synchronous native audit gates (`runNativeGates`) run sequentially inside one audit
  process; the asynchronous roadmap verifier and every worktree command share the K.
