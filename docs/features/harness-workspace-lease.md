# Harness workspace lease

> Roadmap item `harness-workspace-lease` (v1.26.5, P0).
> While a roadmap run owns the trunk, the trunk belongs to it. The rule lives in
> the execution layer (a cross-process flock), not in prompt text: a second
> process gets a typed `WorkspaceLocked` for every mutating operation, and the
> TUI shows the owner and its own read-only state.

## What changed

### New module `packages/opencode/src/nocowboy/workspace/lease.ts`

| Export | Responsibility |
|--------|----------------|
| `acquire` / `release` / `status` / `peek` | Take the trunk lease for a run (`Flock` keyed by `git rev-parse --git-common-dir`), hold it with a heartbeat, and report the owner. `peek` is the synchronous read model for the TUI; it never claims or clears anything. |
| `WorkspaceLocked` | Typed refusal (`code = "workspace_locked"`) carrying `owner { sessionID, pid, host, bootId, runId, worktree, since, heartbeatAt }`, the rejected action and a human explanation. |
| `assertToolAllowed` | The machine gate. Mutating tools are checked before their body runs; read-only tools are not gated. Bash from a non-owner must match a conservative read-only allowlist — an unknown command counts as a write. |
| `registerSubagent` | Records the one item-worktree directory a subagent session may write. |
| `forceUnlock` | Cancels the run **first**, then releases the lock. A live foreign owner is signalled (SIGTERM, same host) and must be observed dead before the lock is reclaimed. |
| `assertTrunkStable` / `noteTrunk` | Trunk drift detector: `HEAD` + tree + `git status --porcelain`. A change outside the roadmap paths stops the merge and lists the files; the run observes its own commits/metadata so they are not drift. |
| `assertCommandAllowed` | Gate for the agent-facing `roadmap import` (CLI handler and `workspace.import-backlog` RPC). |

### `packages/core/src/util/flock.ts`

- `tryAcquire` — a single non-blocking attempt; "someone else owns the trunk" is
  an answer, not a five-minute wait.
- `inspectSync` / `lockPath` — read-only inspection for the badge and errors.
- Owner metadata now carries `bootId`, and `stale()` treats a dead pid (same host
  and boot id) as stale immediately. A SIGKILLed owner is reclaimable in
  milliseconds instead of after the full 60 s stale window.

### Integration

- `packages/opencode/src/tool/tool.ts` — every tool call passes through the
  lease gate before `execute`, so the refusal does not depend on the model having
  read its prompt.
- `packages/opencode/src/session/prompt.ts` — a roadmap run acquires the lease
  when it is armed and at the start of each run loop (covers a run restored after
  a restart); a foreign lease pauses the run. Pause/clear/complete release it.
  `/unlock --force` stops the run and releases. `workspace.import-backlog`
  refuses while a foreign run owns the trunk.
- `packages/opencode/src/tool/task.ts` — registers a subagent session with the
  item-worktree `directory` it was given.
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finish` runs the
  drift check before `git merge --ff-only` and lists the drifted files; own
  metadata commits and merges call `noteTrunk`.
- `packages/opencode/src/cli/cmd/roadmap.ts` — `roadmap import` refuses while a
  foreign lease holds the trunk.
- `packages/opencode/src/command/index.ts` — `/unlock` command entry.
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/workspace-lease-row.tsx`
  — sidebar badge: `this run owns the trunk` for the holder, `read-only · session
  … · run …` for a second instance; refreshed from the lock metadata, cleared on
  unmount.

### Configuration

`NOCOWBOY_WORKSPACE_LEASE_STALE_MS` overrides the stale window (default 60 s);
the heartbeat runs at a third of it. The leaf lock is the filesystem directory —
metadata is reused for the UI and the error text only.

## Acceptance criteria → evidence

| AC | Evidence |
|----|----------|
| 1. Two processes: edit/write/patch/mutating bash/worktree start\|finish\|abort/roadmap import from B are rejected with a typed error; read-only tools work; unknown bash from B is rejected. | `packages/opencode/test/nocowboy/workspace-lease.test.ts` → `refuses a second process with a typed WorkspaceLocked and keeps read-only working` (asserts `code === "workspace_locked"`, owner session/run, the matrix for `write/edit/apply_patch/search_replace/roadmap_audit`, `worktree start/finish/abort/queue`, `rm -rf`, unknown `pnpm install`, a worker without directory; read/grep/glob, `git status`, `bun run typecheck`, `worktree status` pass). The gate runs in `Tool.wrap`. |
| 2. A subagent with an item-worktree `directory` writes there; a worker without `directory` is rejected. | Same file → `confines a subagent to its item worktree and refuses a worker without one`: owner writes the trunk; a registered child writes inside its worktree (edit + apply_patch) and is refused in the trunk and in `/etc/passwd`; `task worker` without `directory` is refused, a directory outside `.nocowboy/worktrees` is refused, a valid worktree directory passes. |
| 3. A crash releases the flock; stale metadata neither blocks a new run nor allows two owners. | Same file → `releases the flock when the owner dies and ignores stale metadata`: a child process holds the lease, is SIGKILLed; a ghost metadata file is written into `.git/nocowboy-state/workspace-lease.json`; the next `acquire` succeeds by poll (< 3 s, stale window is 60 s → proves the dead-pid path), and a second process is still refused with `workspace_locked`. |
| 4. Force unlock cancels the run first, then releases; two writers impossible. | Same file → `stops the run before releasing the lease on force unlock` (the stop callback observes `heldByThisProcess === true`; afterwards the lease is gone) and `force unlock stops a live foreign owner first, then releases the lock` (child owner alive → `stopped: "signal"`, child exited, `peek().held === false`, the next `acquire` succeeds exactly once). |
| 5. Trunk drift outside allowed roadmap paths stops the run before merge and lists the files. | Same file → `stops a merge when the trunk drifted outside the roadmap paths`: a dirty `src/a.ts` is reported, a docs-only change is allowed, a foreign commit is reported until `noteTrunk` observes it. `task-worktree.ts` calls `assertTrunkStable(root)` before `git merge --ff-only` and returns the file list; the returned run stops the conductor before the merge. |
| 6. Status shows owner and read-only; the refusal does not depend on the prompt. | `workspace-lease.test.ts` reads the same state from a **second process** (`mode: "peek"`) and asserts `held: true`, `ours: false`, `owner.sessionID` — this is what the sidebar reads via `peek()`. `workspace-lease-row.tsx` renders `read-only · session … · run …` for a foreign owner and `this run owns the trunk` for the holder; the badge refreshes on a cleared interval. The gate is in `Tool.wrap`, before the model's tool body. |

### Commands and results

```text
$ cd packages/opencode && bun run test workspace-lease
[1/1] PASS nocowboy/workspace-lease.test.ts (3.4s)
1 files | 1 passed | 0 failed | 0 flaky | 3.4s

$ cd packages/opencode && bun test test/tool/task.test.ts
31 pass, 0 fail

$ cd packages/opencode && bun test test/nocowboy/task-worktree.test.ts \
    test/nocowboy/worktree-tool.test.ts test/nocowboy/roadmap-audit-tool.test.ts \
    test/nocowboy/goal-command.test.ts test/tool/shell.test.ts
159 pass, 0 fail

$ bun run typecheck            # worktree root
Tasks: 14 successful, 14 total

$ bun scripts/quality-ratchet.ts
✅ quality ratchet passed

$ bun scripts/graph-audit.ts
✅ graph audit passed: no new findings
```

## Notes and limits

- The typed error is thrown before the tool body; existing tool error handling
  surfaces its message (owner session/run/pid/worktree) in the tool part.
- A second instance may still write inside its **own** task worktree (paths
  under `.nocowboy/worktrees/`): that is not the trunk and cannot merge without
  the gated `worktree` tool. Everything else that writes the trunk is refused.
- Force unlock signals a same-host owner with SIGTERM and waits (50 ms poll,
  5 s deadline) for it to exit; an owner on another host is refused, never
  silently evicted.
- The TUI badge is a component reading `peek()`; the data path is covered by the
  second-process test, the rendering itself is not snapshot-tested.
