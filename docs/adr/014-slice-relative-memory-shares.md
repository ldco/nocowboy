# ADR-014: Slice-relative memory shares — throttle instead of per-instance kill

**Status:** Accepted
**Date:** 2026-11-11
**Author:** NoCowboy Architect
**Related:** ADR-013 (no-kill memory policy), `docs/adr/008-independent-harness.md`,
`packages/opencode/src/nocowboy/harness/launcher.ts`

## Context

ADR-013 removed the SIGTERM watchdog and left the kernel's per-scope
`MemoryMax=9G` as the last line of defence. The number was a constant:

```ts
export const SCOPE_MEMORY_MAX = "9G" // "slice is 18G/4G, split evenly per instance"
```

That is `18 GiB / 2`, hard-coded for exactly two instances. It is wrong the
moment a third starts:

| Instances | Sum of per-scope caps | Slice pool | Result |
|---|---|---|---|
| 1 | 9 GiB | 18 GiB | half the machine unused |
| 2 | 18 GiB | 18 GiB | exactly full |
| 3 | **27 GiB** | 18 GiB | the third cap means nothing; the pool OOMs |
| 4 | **36 GiB** | 18 GiB | same, worse |

Measured on the target machine: `harness.slice/memory.max = 19327352832`
(18 GiB), the live scope `memory.high = max`, `memory.swap.max = 2 GiB`
(a second hard-coded constant), and every cgroup file is writable by uid 1000
(`-rw-r--r-- ldco ldco`). The slice owner can therefore re-balance at runtime
without root and without `systemctl`.

## Decision

**The pool is fixed; the share is computed from the live instance count.**

For `N` live instances in `harness.slice`:

| Knob | Value | Effect |
|---|---|---|
| `MemoryHigh` | `pool / N` | throttle: allocations slow down and reclaim into swap; the process **keeps running** |
| `MemoryMax` | **unset** | no hard cap anywhere: `memory.max` is an OOM killer for its cgroup. The slice and every scope are cleared to `max`; the pool is enforced by `memory.high` |
| `MemorySwapMax` | `pool / N` | eviction is shared the same way; one instance cannot swap out the others |

Rules:

1. **Count live scopes, not stale directories.** `liveScopes` includes a scope
   only when `cgroup.procs` is non-empty. Dead scopes left after a crash do not
   shrink anyone's share.
2. **A new instance shrinks its neighbours.** `rebalanceMemory` rewrites
   `memory.max`, `memory.high` and `memory.swap.max` for every live scope at
   supervisor start and after each child exit. The first instance no longer
   holds a 9 GiB share forever.

   Return happens on an event, not only on a clean exit: each watcher holds a
   `pidfd` for the neighbours' supervisors and polls it together with PSI, so a
   `kill -9` neighbour triggers an immediate rebalance (measured: survivor went
   from `pool/2` to `pool` within 2 s). The PSI trigger is single-shot per fd —
   it is armed once and re-armed only after a read; the first implementation
   re-armed every turn and died with `EBUSY` on the first sibling event.

   Guarded by a hard gate: `bun scripts/tools/harness-status.ts --assert` exits
   non-zero when a live scope lacks a watcher, or its `memory.high` differs from
   `pool / liveCount`. ADR-016 fixes the gate to derive the expected share from
   the pool, not from slice `memory.max`, which this ADR removed.
3. **The pool is configurable:** `HARNESS_SLICE_MEMORY_MAX` (bytes), default
   40 percent of physical RAM (floor 2 GiB). A machine with a different slice
   size sets it once.
4. **Fail soft.** An unwritable cgroup file is a warning, never a crash: the
   instance degrades to "no throttle", which is strictly better than refusing to
   start.
5. **The graceful stop is also share-relative.** The PSI watcher (ADR-013 §A5)
   warns at 95 % and saves at 99 % of `pool / N`, never of a constant. A third
   instance automatically moves both thresholds down.
6. **The terminal and NoCowboy are exempt from kernel OOM** through the
   root-installed guard (`docs/features/terminal-oom-protection.md`): a 10-second
   system timer sets `oom_score_adj=-1000` on the terminal, the compositor and
   every harness process, and caps the terminal at 8% of RAM. Without the guard
   the product child is the fallback victim and the session restarts.
7. **The pool is derived from the machine.** `defaultPoolBytes()` = 40
   percent of physical RAM (floor 2 GiB), overridable with
   `HARNESS_SLICE_MEMORY_MAX`. An 18 GiB slice on an 8 GiB laptop was fiction;
   the formula removes it.
8. **No `MemoryHigh` livelock guarantee by accident.** `memory.high` reclaim can
   slow a process to crawl under sustained allocation. That is the intended
   behaviour ("slow down, do not die"), and the swap share bounds how much it
   costs. It is not a kill.

At `N = 1` the instance gets the whole pool as its throttle and cannot be
killed by a share calculation. At `N = 3` each gets 6 GiB of throttle and 18 GiB
of headroom, so the pool can never be over-subscribed by cap arithmetic.

## Consequences

**Easier:** any number of instances is safe by construction; there is no fixed
"9G" to forget; `MemoryHigh` turns a shortage into latency instead of data loss.

**Harder:** `memory.high` throttling can make an over-allocating instance feel
frozen while it reclaims. Mitigation: `MemoryAdmission` refuses new LLM steps
above the budget, so the process should not allocate into the throttle in the
first place; the throttle is the backstop, not the plan.

**Risks:**

- 🟡 A kernel without cgroup v2 has no `memory.high`; `liveScopes` returns
  nothing, `rebalance` is a no-op, and the instance runs uncapped. Accepted:
  the alternative is a hard-coded number that is wrong for every N.
- 🟡 A future slice size change must update `HARNESS_SLICE_MEMORY_MAX`; the
  default is documented and asserted in a test.

## Revisit triggers

1. A slice budget larger than 18 GiB becomes the default.
2. `memory.high` livelock is observed under normal (not adversarial) workloads —
   replace the throttle with an explicit admission queue and keep `max = pool`.
3. Instances stop being interchangeable (for example, a shared server plus thin
   clients) — the share formula then needs weights, not equality.

## References

- ADR-013 — no-kill policy this ADR makes arithmetic-safe
- `packages/opencode/src/nocowboy/harness/launcher.ts` — `memoryPlan`,
  `rebalanceMemory`, `liveScopes`, `scopeArgv`
- `test/nocowboy/harness-launcher.test.ts` — N = 1..4 divisibility
