# Harness width benchmark: 4 / 6 / 8 (v1.26.5)

> Roadmap item `harness-width-8-benchmark` (P1). A default width is a promise
> about throughput; this report replaces the belief with a reproducible
> measurement before `DEFAULT_ROADMAP_PARALLEL` moved off 4.

Implementation commit: `142febf267` (branch `task/harness-width-8-benchmark`).

## Headline

| width | wall time | throughput | gain vs 4 | gain vs prev | provider wait (share) | 429s | heavy wait | load mean/peak | audit pass | false-PASS | escaped | retries | peak slots |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 4 | 36m 27s | 32.92 items/h | — | — | 0ms (0.0%) | 0 | 0ms | 1.80 / 4.00 | 100% | 0 | 0 | 1 | 4 |
| 6 | 26m 40s | 45.00 items/h | 26.8% | 26.8% | 0ms (0.0%) | 0 | 2m 40s | 2.45 / 4.30 | 100% | 0 | 0 | 1 | 6 |
| 8 | **22m 8s** | **54.22 items/h** | **39.3%** | **17.0%** | 4m 11s (6.2%) | 0 | 6m 7s | 2.96 / 5.30 | 100% | 0 | 0 | 1 | 8 |
| 10 | 21m 36s | 55.56 items/h | 40.7% | 2.4% | 11m 23s (16.8%) | 0 | 18m 19s | 3.03 / 5.60 | 100% | 0 | 0 | 1 | 10 |
| 12 | 19m 30s | 61.54 items/h | 46.5% | 9.7% | 17m 11s (25.3%) | 0 | 25m 0s | 3.36 / 6.60 | 100% | 0 | 0 | 1 | 12 |

**Decision:** `DEFAULT_ROADMAP_PARALLEL` is **8**. Width 8 cuts wall time by
**39.3%** versus width 4 on the same 20-item set, keeps provider queue wait at
**6.2%** of model-call time, and has zero false-PASS / escaped defects.

**Cap:** `ROADMAP_PARALLEL_MAX` **stays 8**. Width 10 adds only 2.4%; width 12
adds 9.7% more wall-time but pushes provider queue wait to **25.3%** and heavy
wait to 25 minutes. The cap is a thrash/queue decision, not a silent "8 is
enough": the 10/12 measurement is in the table and the rationale is below.

## What is measured

One fixed set of 20 synthetic roadmap items runs at widths 4, 6, 8, 10 and 12.
Each item has the same shape as a real roadmap item:

- worker: 4 model calls, 2 heavy commands (`bun test`, `bun run typecheck`), in
  a fixed order;
- review: one model call;
- approve: the heavy item verify plus cpu attestation bookkeeping;
- merge: a serialized merge slot;
- audit: one roadmap-wide verifier at the end.

The item set is generated from the fixed seed `0x5eed1e55`; the report includes
a SHA-256 fingerprint of the resulting durations. Same seed and same code →
byte-identical report. Nothing reads the wall clock, the network or the provider.

The model goes through the **real** scheduling and metrics code:

- item selection: `Autopilot.batch` (`session/autopilot.ts`), the same selector
  the conductor uses; widths above the hard cap repeat the window instead of
  bypassing it;
- phase records and summary: `newItemMetrics`, `applyPhaseUpdate`, `appendWait`,
  `completeItem`, `summarizeRun` (`roadmap/metrics.ts`), i.e. the p50/p90,
  wall-time and throughput numbers have exactly the semantics the operator sees
  in `nocowboy roadmap metrics`. Each width run is exposed as the same
  `{ run, summary, items }` payload that `roadmap metrics --json` emits; a test
  asserts `summary` equals `summarizeRun(items)` instead of a parallel shape.

The fake clock is a discrete-event loop: every task has a duration; slots are
granted FIFO; a queue wait is recorded on the item with `kind: "provider"` or
`kind: "heavy"`. There are no timers and no randomness at run time.

### Governor limits in the model

| Limit | Value | Source |
|---|---:|---|
| heavy concurrency | 4 | `governor/limits.ts` default |
| provider concurrency | 6 | `governor/limits.ts` default |
| provider calls/hour | 240 | `governor/limits.ts` default |
| provider retries / backoff | 3 / 1s–30s | `governor/limits.ts` default |
| merge slot | 1 | merges are serialized |
| dispatch protocol | slot pool: refill as items merge | `harness-slot-pool.md` |

The slot-pool protocol is the one the width is calibrated for: when an item
merges, its slot is refilled immediately with the next ready item. Audit #2 runs
once at the end. The current wave conductor (`harness-slot-pool` is still
planned) is a separate limiter; until it lands, the ceiling this report measures
is the target, not a promise the wave protocol already delivers.

## Per-phase p50 / p90

Durations are from completed phases only. `claimed` is 0ms by construction.

| phase | width 4 p50 | width 4 p90 | width 8 p50 | width 8 p90 |
|---|---:|---:|---:|---:|
| worker | 4m 13s | 4m 33s | 4m 34s | 5m 13s |
| review | 40s | 46s | 40s | 46s |
| approve | 48s | 54s | 51s | 55s |
| merge | 15s | 21s | 15s | 29s |
| audit | 2m 40s | 2m 40s | 2m 40s | 2m 40s |

The bottleneck is the worker at every width (p50 share 49.0% at width 4,
50.7% at width 8): more width does not make one item's worker faster, it keeps
more workers busy. Review and approve durations are flat; merge p90 grows from
21s to 29s because the merge slot is shared, and merge queue wait grows from 40s
to 84s.

## Provider waits, 429s and load

- **429s are 0 at every width.** The shared provider governor admits at most 6
  model calls; extra width becomes a provider queue wait (and is recorded on the
  item), not a 429 storm. The table therefore reports the wait pressure that the
  governor absorbs.
- Provider wait: 0ms at 4 and 6; 4m 11s at 8 (6.2% of the 67m 53s of provider
  call time); 11m 23s at 10; 17m 11s at 12 (25.3%). The 10/12 step is the
  thrash boundary.
- Heavy wait: 0 at 4, 2m 40s at 6, 6m 7s at 8, 18m 19s at 10, 25m at 12.
- Load is a time-weighted concurrency proxy (heavy 1.0, merge 0.5, cpu 0.5,
  provider 0.15), not OS load average. Mean/peak rises 1.80/4.00 → 2.96/5.30
  from width 4 to 8; no width exceeds the sum of the governor slots.
- Peak slots: exactly 4, 6, 8, 10 and 12 in-flight items; provider active never
  exceeds 6 and heavy active never exceeds 4 at any width.
- Modeled tokens: 813,285 per run at every width. The one routed verify failure
  re-runs the worker (including its model calls) at every width, so the token
  total is width-invariant on this set; retries are counted explicitly. Tokens
  are modeled at 6,000 input + 45 output tokens per model second, not
  provider-metered usage.

## Failure routing and false-PASS

The set intentionally makes item `bench-07` fail its verify on the first
attempt. At every width the failure is caught in `approve`:

1. the approve phase is recorded `failed`;
2. the item is returned to the worker (`in_progress`, worker `running`, merge
   attempt not incremented);
3. it is re-worked, re-reviewed, re-verified and only then merged.

The audit-failure path is the same class of routing: a failing audit records
`audit: failed` for every merged item and returns it to `in_progress`, so
nothing is promoted to `done`. The test suite exercises that path with an
injected audit failure (`auditFailures: 1`): 2 audit attempts, 1 pass, 1 fail,
20 items routed back, all 20 done only after the passing audit, false-PASS 0.

In the default run: one routed verify failure, `retries = 1`, audit pass rate
100%, **false-PASS 0, escaped defects 0** at every width.

## Reproducer

From the worktree/repository root:

```bash
# The committed report (values in this document):
bun run scripts/benchmark-width.ts

# Machine-readable full report:
bun run scripts/benchmark-width.ts --json

# Markdown table used above:
bun run scripts/benchmark-width.ts --markdown

# Same route through the CLI:
bun run --cwd packages/opencode --conditions=browser src/index.ts roadmap benchmark-width
```

Explicit inputs (defaults are the committed run):

```bash
bun run scripts/benchmark-width.ts --widths 4,6,8,10,12 --base 4 --max 8
```

Determinism check: run the command twice and diff the output; it is identical.

## Why the default changed

The change rule is mechanical, not taste:

- a candidate must cut wall time by at least 10% versus the baseline (4);
- it must not exceed the production cap (8) for the default decision;
- provider queue wait must stay at or below 10% of provider call time;
- audit pass rate must be 100%, with false-PASS and escaped defects at zero.

Width 8 is the fastest measured width under the cap and clears all four
conditions (39.3% gain, 6.2% wait share, 100% audit, zero defects). Width 6 also
clears them (26.8%, 0% wait) but is slower. Width 8 is therefore the measured
default. `DEFAULT_ROADMAP_PARALLEL = 8` in `session/goal.ts`.

## Why the cap stays 8

Width 10 adds only 2.4% wall time and width 12 adds 9.7% more, but both are
outside the production cap already. Width 12 is rejected for a default or cap
increase because provider queue wait reaches 25.3% (17m 11s queued for model
calls) and heavy wait reaches 25m; the worktree/worker capacity is 8 batches.
The cap is left at 8 with the measurement recorded above rather than an
unstated "8 is enough".

Note that the saturation detector reports "none through 12": wall time does not
plateau because queueing keeps the slots busy, even as wait pressure grows. The
cap decision is therefore explicit and guard-based, not inferred from a silent
plateau.

## Limitations

- Durations are modeled, not sampled from a production run. The item *shape* and
  governor limits come from the repository; the exact seconds are seeded. This
  is the reproducibility trade-off the ticket accepts.
- Slot-pool semantics are modeled. The wave conductor remains a separate
  limiter (`harness-slot-pool`, planned).
- 429s are modeled as zero because the governor enforces the concurrency cap.
  An external provider limit lower than 6 is not represented; the wait share is
  the safety signal that would move first.
- Token counts are modeled at a fixed rate, not provider-metered.
- The model does not model disk/CPU contention beyond the heavy semaphore, or
  merge conflicts (the synthetic items have disjoint zones, so merges succeed
  after waiting for the slot).

## Acceptance criteria evidence

| AC | Evidence |
|---|---|
| 1. Reproducible 4/6/8 report over one item set, committed in `docs/analysis/` | This document + `bun run scripts/benchmark-width.ts`; item-set hash `4298dc4d5095e2a1`, fixed seed and epoch; output is byte-identical across runs (test `simulation determinism`). |
| 2. Width 8 measured gain, or an explanation | Width 8: 22m 8s vs 36m 27s at 4 (−39.3%), throughput 54.22 vs 32.92 items/h (table above); 17.0% over width 6. |
| 3. No rise in false-PASS/escaped defects; failures routed | Seeded verify failure caught and routed at every width; audit-failure router exercised by test; `falsePass: 0`, `escapedDefects: 0`, `escaped: 0` at all widths; mechanism described above. |
| 4. Default changed only on data; `ROADMAP_PARALLEL_MAX` and rationale documented | Decision rule (10% gain, ≤10% provider wait, 100% audit, zero defects) applied by `recommendWidth`; `DEFAULT_ROADMAP_PARALLEL = 8`; cap kept at 8 with the 10/12 numbers and rationale above. |
| 5. If 8 saturates, a 10–12 measurement and a cap decision are recorded | Widths 10 and 12 measured in the same run (21m 36s / 19m 30s; provider wait share 16.8% / 25.3%; heavy wait 18m 19s / 25m). The saturation detector reports no plateau by 12; the cap decision is explicitly "keep 8" because the guard rejects the wait explosion. |

## Files

- `packages/opencode/src/nocowboy/roadmap/width-benchmark.ts` — deterministic
  simulator, batch/metrics integration, comparison, saturation detection,
  recommendation, cap decision, text/JSON/markdown renderers and CLI.
- `packages/opencode/src/nocowboy/session/goal.ts` — default raised to 8;
  cap documented against the 10/12 measurement.
- `packages/opencode/src/cli/cmd/roadmap.ts` — `roadmap benchmark-width`.
- `scripts/benchmark-width.ts` — root reproducer.
- `packages/opencode/test/nocowboy/roadmap/width-benchmark.test.ts` — 18 tests:
  determinism, slot accounting, waits/429s, scheduler order, failure routing,
  audit routing, saturation, recommendation, cap, CLI.
