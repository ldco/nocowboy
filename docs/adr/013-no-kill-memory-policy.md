# ADR-013: No-kill memory policy — backpressure instead of SIGTERM, checkpoints instead of polling

**Status:** Accepted, partially superseded by ADR-017 (the 99 percent SIGTERM clause of A5 is removed; the 95 percent SIGUSR2 clause stands)
**Date:** 2026-11-11
**Author:** NoCowboy Architect
**Related:** ADR-008 (independent harness), `docs/features/multi-instance-low-rss.md`,
`docs/backlog/1.27.0/harness-timerfd-leak.md`,
`packages/opencode/src/nocowboy/harness/launcher.ts`,
`packages/opencode/src/nocowboy/memory-guard.ts`,
`packages/opencode/src/nocowboy/budget.ts`,
`packages/opencode/src/nocowboy/session/watchdog.ts`,
`packages/opencode/src/nocowboy/session/activity.ts`

## Context

Two instances run as `harness nocowboy` — two full stacks, each in its own
`harness.slice` scope capped at 9 GiB (`memory.max` measured: 9663676416 bytes).
Two policies contradict each other:

1. `multi-instance-low-rss` (done) promises: *"the process is never killed by
   the budget"*.
2. `harness/launcher.ts` reads `memory.stat` every 2 s and sends **SIGTERM** at
   85 % of the cap (7.6 GiB), then respawns.

The log recorded the contradiction as a fact: `SIGTERM code=143 pid=427460
ppid=313043`. Eight parallel workers (~800 MiB per session) push the process to
7.6 GiB, the supervisor kills it, the respawn marks every in-flight tool call
`Interrupted by a restart`, and the context is rebuilt at the user's expense.

Four polling sources: launcher 2 s, `cli/heap.ts` 60 s (heap snapshot +
MemoryGuard), `oom-guard.timer` 10 s, `activity.waitUntilIdle` 1 s sleep loop.
The open P0 `harness-timerfd-leak.md` adds ~1 leaked timerfd per second in the
TUI (RSS 3.3 → 6.2 GiB), so the cost of polling is not theoretical.

Measured facts used by this decision:

| Fact | Value | Source |
|---|---|---|
| scope cap | 9 GiB (`9663676416`) | `/sys/fs/cgroup/.../memory.max` |
| physical RAM | 30.9 GiB | `/proc/meminfo` `MemTotal` |
| PSI availability | present, `some avg10=0.00` | `/proc/pressure/memory` |
| PSI trigger | writable, `poll(POLLPRI)` waits | experiment on the live scope |
| blocking `read()` on PSI from Bun | returns in 10 ms (does not block) | Bun worker experiment |
| systemd `MemoryPressureWatch` | not used; requires `sd_notify` delivery into the child | design decision |

## Decision

### A. Memory: wait, never kill

1. **Remove the SIGTERM watchdog and `POLL_MS` from `launcher.ts`.** The
   supervisor no longer observes memory. The hard boundary is the kernel, and it
   is **slice-relative**: every live instance gets `memory.high = pool / N` and
   `memory.max = pool` (ADR-014). A shortage throttles an instance; only a
   pool-wide catastrophe can OOM-kill, and the throttle exists to prevent it.

2. **Backpressure at checkpoints instead of background observation.** Pressure
   is detected where the process is about to allocate:
   - before spawning a subagent — `guardHeavy` (already in `tool/task.ts`);
   - before an LLM step — `guardHeavy`; on `exceeded` the step is **deferred**
     with backoff, then re-checked (never started while over budget);
   - indexing / MCP — already refuse to grow;
   - context compaction under pressure — already present, no busy loop.

3. **MemoryGuard leaves the 60 s heap timer.** Sampling happens only at
   checkpoints. `heap.ts` remains solely for the debug heap snapshot behind
   `NOCOWBOY_AUTO_HEAP_SNAPSHOT` (`unref`).

4. **Thresholds sample this scope, never a shared ancestor** (root cgroup fix,
   2026-11-11): soft 6 GiB, relief at 90 %.

5. **A saving stop, not a kill switch.** The 85 % SIGTERM watchdog is gone.
   What replaces it is event-driven and relative to the instance's share
   (ADR-014): a watcher process (the same binary, `__memory_watch__`) blocks in
   `poll()` on the scope's PSI trigger — no timer — and on a stall samples the
   scope's anon. At 95 % of the share it sends SIGUSR2 (release caches, keep
   running); at 99 % it sends SIGTERM so the session is flushed and the
   supervisor restarts it with `--session`. `poll()` comes from libc through
   Bun's built-in FFI: no extra binary, no native addon, no compiler at install
   time. If FFI or PSI is unavailable, the watcher exits and the instance runs
   with the kernel `memory.high` throttle only.

### B. Timeouts: transport liveness is not a progress stall

| Constant | Was | Becomes | Rationale |
|---|---|---|---|
| `stream_first_event_timeout_ms` | 600 000 | **90 000** | first SSE byte (keepalive included) arrives in seconds; 90 s of silence means a dead connection → reconnect, not cancel |
| `stream_idle_timeout_ms` | 300 000 | **120 000** | between events; providers emit usage/keepalive more often |
| `subagent_stall_timeout_ms` | 600 000 | **180 000** | stall only counts with **no** in-flight tool and no pending permission/question; three minutes of LLM silence is enough |

On trip the behaviour changes from "cancel the work" to **escalation**: status
`stalled`, a user-visible notice, and only the attempt budget
(`MAX_TASK_ATTEMPTS`) terminates. A worker that is really building sends
`keepAlive` — that is progress, not a stall.

### C. Polling: replacement map

| Source | Was | Becomes |
|---|---|---|
| `launcher.ts` `POLL_MS` | 2 s `memory.stat` read | **removed** — PSI `poll()` event + kernel throttle |
| `cli/heap.ts` | 60 s (snapshot + MemoryGuard) | debug snapshot only, behind the flag, `unref`; MemoryGuard samples at checkpoints |
| `oom-guard.timer` | 10 s systemd | `OnBootSec` + 60 s (WezTerm's transient unit only changes on launch) |
| `activity.waitUntilIdle` | 1 s sleep loop | one deadline `sleep` raced with a `Deferred` resolved by `touch` |

The PSI trigger is available (`poll POLLPRI` waits), but Bun has no `epoll`
surface and a blocking `read()` returns immediately. A native helper is not
justified while the checkpoint model covers the same need.

## Consequences

**Becomes easier:** no kill loop under normal two-instance pressure; no
background memory probes; one place decides "we are over budget".

**Becomes harder:** the kernel is the last line of defence — a genuine 9 GiB
overrun still OOM-kills that scope. This is deliberate: the alternative is
killing the whole session set.

**Risks:**

- 🟡 Removing the watchdog drops the early signal. Mitigated by the
  intermediate step (A5) and two-instance confirmation before A1.
- 🟡 90 s first-event may be short for a cold prefill. Mitigated by counting
  provider keepalive as a live signal; the value stays configurable.

## Revisit triggers

1. A provider sends no keepalive for longer than 90 s during a cold prefill —
   raise first-event to 180 s.
2. A truly event-driven pressure signal becomes necessary — add a native PSI
   helper (systemd-oomd style) and revisit the checkpoint model.

## References

- `docs/features/multi-instance-low-rss.md` — budget policy this ADR aligns with
- `docs/backlog/1.27.0/harness-timerfd-leak.md` — why polling is expensive here
- `docs/adr/008-independent-harness.md` — harness ownership policy
