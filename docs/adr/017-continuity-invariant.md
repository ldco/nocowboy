# ADR-017: Continuity invariant — the harness never terminates its product

**Status:** Accepted
**Date:** 2026-11-12
**Author:** NoCowboy Architect
**Related:** ADR-013, ADR-014, ADR-016 (supersedes their restart clauses),
`docs/analysis/roadmap-repoll-memory-2026-11.md`

## Context

The harness is the source of proof. Every restart it performs destroys the
evidence it exists to produce: running tool calls and subagents are relabelled
`Interrupted by a restart` (`session/session.ts` `settleInterrupted`), the
context is rebuilt at the cost of the user, and the chain auto -> worker ->
reviewer -> auto is torn.

Measured 2026-11-12: scope `run-p525145` reached `anon 5664 MiB` against
`memory.high 6341 MiB` (`memory.events high = 5823`) and the process terminated;
its `pts/2` instance (pid 658930, 5.81 GB) disappeared. This is not a bug: it is
the policy ADR-013 section A5 deliberately wrote — SIGUSR2 at 95 percent,
**SIGTERM at 99 percent** (save, then restart with `--session`) — plus
`launcher.ts` respawning any non-zero exit and `memory-admission.ts`
`requestRestart` signalling the product when admission is exhausted.

The requirement is absolute: the product must never be terminated or restarted
by the harness for resource management, binary refresh, lock release or timeout.
A kill is admissible only when a human initiates it.

## Decision

**Invariant.** No harness component — the memory watcher, the supervisor, the
admission gate, the lease owner, any watchdog — sends a terminating signal to
the product process, and none restarts it. Resource pressure is handled by
degradation, never by termination.

**Permitted terminations (each human-initiated or post-exit):**

1. A human sends SIGTERM/SIGINT/SIGKILL from a terminal, or closes the TUI
   (clean exit code 0).
2. The kernel OOM-killer selects the scope (`memory.max`): a physical
   catastrophe that the harness prevents by holding `anon < max` through
   refusal, not a harness decision. It is the only remaining non-human
   termination, and the durable checkpoint below is what makes it recoverable.
3. `reapScope` (`launcher.ts:419`) SIGTERM/SIGKILL of leftover MCP proxies. It
   runs only on the exit path after the product is gone, never against the
   running product.
4. `forceUnlock` (`workspace/lease.ts`) signalling a non-harness owner: the
   human runs `/unlock --force`, so the signal is the act of the human. The
   harness-product guard already merged keeps it from ever signalling a live
   harness.
5. A single crash retry: a non-zero exit **below 128** (not a signal) is
   restarted once, with the recorded session, and then the supervisor gives up.
   A signal (128 and above: SIGTERM, SIGINT, SIGKILL) is never retried, so a
   human or the kernel stays final. Resource pressure cannot reach this path:
   the watcher no longer terminates the product.

**Migration map (file:line -> action):**

| Path | Now | Becomes |
|---|---|---|
| `harness/memory-watch.ts:386-388` | 99 percent -> `process.kill(pid,"SIGTERM")` | remove the save/SIGTERM branch; keep 95 percent SIGUSR2 (release caches, keep running). Above 95 percent only the kernel `memory.high` throttles. `SAVE_RATIO` and the `save` action are deleted; `decidePressure` returns `warn` or `none` only. |
| `harness/memory-watch.ts:32,34` | `WARN_RATIO 0.95`, `SAVE_RATIO 0.99` | keep `WARN_RATIO`; drop `SAVE_RATIO`. |
| `harness/launcher.ts:605-611` | respawn every non-zero exit with `--session` | one crash retry only: a non-zero exit below 128 is retried once (`CRASH_RESTART_LIMIT`) with the recorded session; a signal (128 and above) returns its code. `shouldRespawn` and the unconditional respawn are gone. |
| `session/memory-admission.ts:143-153` | `requestRestart` -> SIGTERM to self | delete `requestRestart`. On bounded-wait exhaustion the caller receives `ok:false` and marks the work deferred or blocked with the memory reason; the process stays alive and the user is notified. |
| `harness/launcher.ts:453,466,618,653` | reap and cleanup kills | keep: post-exit and interrupted-wait only; documented under permitted (3). |
| `workspace/lease.ts` `forceUnlock` | SIGTERM to the owner | keep the harness guard; documented under permitted (4). |

**Degradation instead of death.** The chain replacing the kill switch:

1. At 95 percent of the share the watcher sends SIGUSR2; the product releases
   caches and keeps running. It is now the only signal the watcher can send.
2. At checkpoints (LLM step, subagent spawn) `awaitAdmission` defers with
   backoff. When the bounded window is exhausted it returns `ok:false`, the work
   is deferred or marked blocked, and nothing starts while over budget.
3. Above 95 percent the kernel `memory.high` throttles the scope: throughput
   degrades, but the session, the turn and every subagent stay alive. The user
   sees a notice that memory is at the ceiling and work is degraded, not a
   restart.

**Durable checkpoint (recovery from the one remaining kill).** Before each tool
call and subagent spawn the harness records, in the session store, enough to
resume: tool id, arguments, worktree, and a resumable marker. The row lives in
`run_checkpoint` (same SQLite database as the session) and is written before the
call runs; every exit except a process death marks it done. An orphan `started`
row is the evidence of a death mid-call. After a kernel OOM or a human kill,
`settleInterrupted` marks the part `interrupted` and attaches
`metadata.resumable = { tool, argsDigest, args, worktree }`, then abandons the
row so a second read cannot resurrect the same point. The tool call is re-runnable
and the subagent resumes in its worktree by `task_id`. This turns Interrupted by
a restart from a loss into a checkpoint.

Implemented in `session/checkpoint.ts` (write/complete/orphan queries) and wired
in `session/prompt.ts` around every tool execution, with the recovery read in
`session/session.ts` `settleItems`.

**Gate against regression.** A static check fails the build if a resource path
reintroduces termination: it forbids a terminating signal to the product pid and
any `requestRestart` inside `harness/` and `session/memory-admission.ts`, and it
asserts that `decidePressure` has no save action and that `supervisor` has no
respawn branch. The invariant is recorded in `docs/PRINCIPLES.md` as ENFORCED
with the gate command, not as ADVISORY.

## Options considered

- **Kill at 99 percent (status quo, ADR-013 A5).** Rejected: it is exactly the
  interrupt the requirement forbids, and it destroys in-flight proof.
- **SIGUSR2 plus restart on repeated pressure.** Rejected: still a restart, and
  the restart loses the turn.
- **Degrade under `memory.high` plus a checkpoint.** Chosen: the only
  non-terminating option that still bounds memory.

## Consequences

**Easier:** no restart loop; the turn and its subagents survive pressure; one
invariant with a gate instead of per-ADR carve-outs.

**Harder:** memory relief becomes the job of the product (SIGUSR2 cache release,
the merged roadmap read and view caches), and the ceiling must be honest
(ADR-016) or the kernel becomes the only backstop.

**Risks:** a true leak now degrades a session to throttled instead of restarting
it. Mitigation: `awaitAdmission` surfaces the refusal, and the operator override
`NOCOWBOY_MAX_RSS_MB` covers unsliced hosts.

**Price of the invariant:** if the product crashes on its own, the supervisor no
longer brings it back; the terminal shows the exit and the human starts it
again. That is deliberate: an automatic restart silently destroys in-flight
proof, a visible exit does not. The durable checkpoint is what keeps the cost of
a human-initiated restart low.

## Superseded clauses

- ADR-013 A5 (95 percent SIGUSR2, 99 percent SIGTERM save-and-restart): the
  SIGTERM clause is removed, the SIGUSR2 clause is kept.
- ADR-013 consequence escalate to a graceful restart: replaced by deferral.
- ADR-016 decision 5 (bounded `awaitAdmission` then `requestRestart`): the
  restart escalation is removed, deferral remains.

## Revisit triggers

1. A session hits the kernel OOM-kill despite the refusal gate: the ceiling
   (ADR-016) or `POOL_FRACTION` is wrong, not the invariant.
2. Throttled sessions become unusable: add a native PSI backoff or a stronger
   cache-release hook, still without termination.

## References

- `docs/adr/013-no-kill-memory-policy.md`, `014-slice-relative-memory-shares.md`,
  `016-honest-ceiling-without-cgroup.md`
- `packages/opencode/src/nocowboy/harness/memory-watch.ts`, `launcher.ts`
- `packages/opencode/src/nocowboy/session/memory-admission.ts`
- `docs/analysis/roadmap-repoll-memory-2026-11.md`: the measured restart loop
