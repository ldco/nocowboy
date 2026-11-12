# ADR-016: Honest memory ceiling without a cgroup — no invented RSS cap, system pressure only

**Status:** Accepted, partially superseded by ADR-017 (the requestRestart escalation in decision 5 is removed; checkpoint deferral stands)
**Date:** 2026-11-11
**Author:** NoCowboy Architect
**Related:** ADR-013, ADR-014, `packages/opencode/src/nocowboy/budget.ts`,
`packages/opencode/src/nocowboy/harness/status.ts`,
`scripts/tools/harness-status.ts`, `packages/opencode/src/tool/task.ts`

## Context

`fb18213af0` fixed the scoped case: the process ceiling resolves
`config > env > cgroup memory.high minus 512 MiB > RAM / 16`. Verified live on
2026-11-11: scope `memory.high = 12681 MiB`, resolved ceiling `12169 MiB`,
process RSS `3090 MiB` (25 percent), admitted. The 2026-11-11 outage
(`rssMb=2071 limitMb=1981`, ten minutes of waiting, a graceful restart, three of
three subagent spawns refused) came from the fallback path: `memory.high` was not
set yet, so the resolver fell through to `defaultMaxRssMb` = `RAM / 16` clamped to
`[512, 2048] MiB` — 1981 MiB on a 30 GiB host whose session legitimately holds
2.1 to 3.1 GiB.

The scoped path is correct now, but two holes remain:

1. **The fallback is still RAM/16.** `resolveMemoryLimitMb` falls back to
   `defaultMaxRssMb` when there is no usable container ceiling: the binary
   launched directly (`~/.local/bin/nocowboy`), an IDE or script invocation, a
   missing `harness-run`, cgroup v1, or a non-Linux host. On all of those a
   2 to 3 GiB session exceeds an invented 2048 MiB cap, and the same
   false-positive refusal returns. Today the Linux desktop path is protected
   only by one shell alias (`nocowboy=harness nocowboy` in `~/.zshrc`).
2. **The ADR-014 hard gate is vacuous.** `harness-status --assert` derives the
   expected per-scope share from the slice `memory.max` (`status.ts`). ADR-014
   deliberately set every `memory.max` to `max` (unset), so `sliceMaxMb` is
   `undefined`, `expectedShareMb` returns `undefined`, and the
   `memory.high == pool / N` check never runs. The gate catches only a missing
   PSI watcher; a lost or wrong share is invisible.

## Decision

### 1. No invented ceiling without a container

When the resolver finds no usable container ceiling (`cgroupMemoryHighMb()`
returns `undefined`), the process ceiling becomes **unbounded**. Admission at
the checkpoint then relies on the system-free check that already exists
(`guardHeavySubsystem`: `system.freeMb >= minHeadroomMb + systemReserveMb`) and
on the existing relief hooks. The only way to get a hard RSS ceiling on an
unsliced host is an explicit operator override: `budget.max_rss_mb` or
`NOCOWBOY_MAX_RSS_MB`. The `RAM / 16` fallback is removed.

The refuse-to-grow policy therefore fires on **real machine pressure** (free
memory low), not on a fixed fraction of installed RAM. The admission system
reserve is raised from 256 MiB to **512 MiB** so an unsliced host is never
pinned to zero.

### 2. The scoped path is unchanged

`config > env > cgroup memory.high minus 512 MiB` stays the priority order for
Linux harness instances. No behaviour change for the deployed path.

### 3. Make the ADR-014 gate actually enforce the share

`harness-status --assert` must derive the expected per-scope share from the
**pool** (`sliceMemoryBytes()` = `HARNESS_SLICE_MEMORY_MAX`, else 40 percent of
physical RAM), not from the slice `memory.max`. `violations()` takes the pool as
an input. A scope whose `memory.high` differs from `pool / liveCount` is a FAIL,
exactly as ADR-014 rule 2 intended.

### 4. Reconcile the pool fraction in prose

Code is authoritative: `POOL_FRACTION = 0.4` (40 percent of physical RAM, floor
2 GiB), already measured and deployed (`memory.high = 13297206886` bytes =
`0.4 * os.totalmem()`). The prose that says half of physical memory is wrong.
It is corrected in the `harness/launcher.ts` comments, ADR-014 section 3 and 7,
and the `sliceMemoryBytes` doc comment. Rationale for 0.4: the OS, the terminal,
the compositor and the kernel keep the other 60 percent; on a dev laptop that
headroom is what prevents the freeze this policy exists to stop.

### 5. Subagent spawn follows the no-kill checkpoint policy

`tool/task.ts` called `guardHeavySubsystem` once and refused a fresh subagent
immediately. ADR-013 section A2 says the checkpoint defers with backoff and
re-checks: never started while over budget, not refused on the first sample.
The fresh-subagent spawn now uses the bounded `awaitAdmission`
(`DEFAULT_ADMISSION_WAIT_MS`, or the global `budget.admission_wait_ms`),
identical to the LLM-step path. Resuming an existing session (no new context)
stays allowed without admission.

## Options considered

- **(A) Available-memory-derived cap** (`ceiling = f(MemAvailable)`): rejected.
  It reintroduces a guess. `MemAvailable` swings with reclaimable page cache, so
  a busy but not short host can still land below a 2 to 3 GiB session and
  false-positive.
- **(B) No invented cap, system-pressure-only refusal**: **chosen**. It removes
  the false-positive class entirely. The system-free check and the relief hooks
  already implement refuse-to-grow on real pressure. The explicit operator
  override remains for hosts that need a cap.
- **(C) Self-bootstrap into a harness scope** (`exec harness-run`): deferred.
  Correct end state, but a larger surface: re-exec, argv/env/cwd passthrough,
  loop guard, headless/CI semantics. (B) already removes the failure mode.
  Revisit only if uncgrouped shared servers show real OOM.

## Consequences

**Easier:** no hidden fixed fraction that a normal session exceeds; the gate
that ADR-014 promised finally works; one admission story across LLM steps and
subagents.

**Harder:** an unsliced host has no automatic process cap. The protection there
is the system-free check (raised reserve) plus the operator override. Accepted:
without a container there is no honest boundary, and inventing one is what
caused the outage.

**Risks:**

- Several unsliced processes on one shared host could each hold about 2 GiB
  before the system-free check triggers. Mitigation: `NOCOWBOY_MAX_RSS_MB` is
  the documented operator override for that host class, and the raised 512 MiB
  reserve keeps the machine off zero. Confidence: medium, because the unsliced
  multi-instance shared-server load has not been measured here.
- The ceiling is `Infinity` on the unbounded path. Mitigation: `evaluateMemory`,
  `describeMemory` and `guardHeavySubsystem` treat it as unbounded (percent 0,
  headroom `Infinity`, human text `no ceiling`), covered by unit tests.
- A regression that reinstates a fixed fallback cap would silently return the
  outage. Mitigation: a unit test pins no-container to unbounded, and the fixed
  gate makes the scoped side fail loudly.

## Revisit triggers

1. An unsliced shared server is observed to OOM under concurrent sessions:
   revisit option (C) or document a per-host `NOCOWBOY_MAX_RSS_MB`.
2. `memory.high` livelock is observed under normal workloads (also an ADR-014
   trigger): the throttle strategy changes, not this fallback.
3. `POOL_FRACTION` must differ per machine class: replace the constant with a
   weighted share formula.

## References

- ADR-013: no-kill policy (section A2 checkpoint deferral, which decision 5 aligns with)
- ADR-014: slice-relative shares (whose gate decision 3 makes enforceable)
- `packages/opencode/src/nocowboy/budget.ts`: `resolveMemoryLimitMb`,
  `defaultMaxRssMb`, `guardHeavySubsystem`
- `packages/opencode/src/nocowboy/harness/status.ts`: `expectedShareMb`, `violations`
- `scripts/tools/harness-status.ts`: `--assert`
- `packages/opencode/src/tool/task.ts`: subagent admission
