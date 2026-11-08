# Harness width 8 benchmark (v1.26.5)

> Roadmap item `harness-width-8-benchmark` (P1). Before changing the default
> batch width, measure 4 / 6 / 8 on one stable item set and prove the gain.

Implementation commit: `142febf267` (branch `task/harness-width-8-benchmark`).

## What changed

| File | Change |
|---|---|
| `packages/opencode/src/nocowboy/roadmap/width-benchmark.ts` | New deterministic discrete-event benchmark: fixed 20-item set, real `Autopilot.batch` selection, real metrics (`newItemMetrics` / `summarizeRun`), fake clock, governor slot model (provider 6, heavy 4, serialized merge), provider/heavy/merge waits, load proxy, audit pass rate, failure routing, saturation detection, recommendation and cap decision, text/JSON/markdown renderers, CLI entry. |
| `packages/opencode/src/nocowboy/session/goal.ts` | `DEFAULT_ROADMAP_PARALLEL` raised 4 → 8 on the measured 39.3% wall-time gain; `ROADMAP_PARALLEL_MAX` stays 8 with the 10/12 measurement and rationale in the comment. |
| `packages/opencode/src/cli/cmd/roadmap.ts` | New route `roadmap benchmark-width [--widths 4,6,8,10,12] [--base 4] [--max 8] [--json] [--markdown]`. |
| `scripts/benchmark-width.ts` | Root reproducer: `bun run scripts/benchmark-width.ts`. |
| `packages/opencode/test/nocowboy/roadmap/width-benchmark.test.ts` | 18 tests: determinism, exact slot accounting, provider/heavy waits, scheduler order, seeded verify failure routing, injected audit failure routing, item-metrics `{run, summary, items}` contract, saturation, recommendation, cap guards, CLI. |
| `docs/analysis/harness-width-8-benchmark.md` | Committed report with all numbers, method, reproducer, decision, cap rationale, limitations and AC evidence. |
| `docs/features/harness-item-metrics.md` | The stale "width stays 4" sentence now points at the measured decision. |

## The benchmark model

- **Item set:** 20 fixed items from seed `0x5eed1e55`, fingerprint `4298dc4d5095e2a1`.
  Each item: 4 model calls + 2 heavy commands (worker), one review model call,
  one heavy verify + cpu attest (approve), a serialized merge, and one
  roadmap-wide audit at the end.
- **Clock:** fake, fixed epoch `2026-11-08T10:00:00.000Z`. No `Date.now()`, no
  timers, no randomness at run time. Two runs are byte-identical.
- **Scheduler:** `Autopilot.batch` picks the window; the pool refills as items
  merge (`harness-slot-pool` semantics). Widths above the cap repeat the
  production window instead of bypassing the selector, which is how 10/12 are
  measured without changing the cap.
- **Contract:** each width run exposes the exact `{ run, summary, items }`
  payload of `roadmap metrics --json`; `summary` is `summarizeRun(items)` from
  `roadmap/metrics.ts`, so the comparison consumes the item-metrics contract
  instead of defining a second measurement shape.
- **Governor:** effective limits from `resolveGovernorLimits({}, {})` with the
  environment ignored, so a developer's `NOCOWBOY_*` variables cannot change the
  committed report. Provider 6, heavy 4, 240 calls/h, 3 retries.
- **Waits:** a task queued for a provider/heavy slot records `kind: "provider"`
  or `kind: "heavy"` on the item (same records the CLI prints). Merge-lock wait
  is reported separately because `WAIT_KINDS` has no merge kind.
- **Failures:** item `bench-07` fails its verify once and is routed back to the
  worker at every width. A separate unit test injects an audit failure and
  verifies every merged item returns to `in_progress` before the passing audit.
- **429s:** the shared provider governor admits at most 6 calls, so the model
  reports 0 external 429s and exposes the pressure as provider queue wait. That
  is the signal that would move first if an external provider limit were lower.

## Headline numbers

| width | wall | throughput | gain vs 4 | provider wait | 429s | heavy wait | audit | false-PASS | escaped |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 4 | 36m 27s | 32.92 items/h | — | 0ms | 0 | 0ms | 100% | 0 | 0 |
| 6 | 26m 40s | 45.00 items/h | 26.8% | 0ms | 0 | 2m 40s | 100% | 0 | 0 |
| 8 | **22m 8s** | **54.22 items/h** | **39.3%** | 4m 11s (6.2%) | 0 | 6m 7s | 100% | 0 | 0 |
| 10 | 21m 36s | 55.56 items/h | 40.7% | 11m 23s (16.8%) | 0 | 18m 19s | 100% | 0 | 0 |
| 12 | 19m 30s | 61.54 items/h | 46.5% | 17m 11s (25.3%) | 0 | 25m 0s | 100% | 0 | 0 |

Decision rule (`recommendWidth`): at least 10% wall-time gain vs baseline,
within the cap, provider wait share ≤ 10%, audit pass rate 100%, zero false-PASS
and zero escaped defects. Width 8 is the fastest width under the cap and clears
every guard → default 8. Width 6 also clears the guards but is slower.

Cap decision (`decideCap`): width 10 adds 2.4%, width 12 adds 9.7% wall time but
pushes provider queue wait to 25.3% and heavy wait to 25 minutes. The cap stays
8 for queue/worker-capacity reasons; the measurement is recorded, not ignored.

## Reproducer

```bash
bun run scripts/benchmark-width.ts
bun run scripts/benchmark-width.ts --json
bun run scripts/benchmark-width.ts --markdown
bun run scripts/benchmark-width.ts --widths 4,6,8,10,12 --base 4 --max 8

# CLI equivalent
bun run --cwd packages/opencode --conditions=browser src/index.ts roadmap benchmark-width
```

## Verification

Targeted tests (worktree root):

```bash
cd packages/opencode && bun run test width-benchmark
```

```
Running 1 test files with concurrency 4
[1/1] PASS nocowboy/roadmap/width-benchmark.test.ts (0.7s)
1 files | 1 passed | 0 failed | 0 flaky | 0.7s
```

Related regression suites:

```bash
cd packages/opencode && bun run test item-metrics goal-command goal.test nocowboy/goal
```

```
4 files | 4 passed | 0 failed | 0 flaky | 0.9s
```

Typecheck (worktree root):

```bash
bun run typecheck
```

```
Tasks:    14 successful, 14 total
Cached:   13 cached, 14 total
Time:     5.375s
```

Ratchet gates (worktree root):

```bash
bun scripts/quality-ratchet.ts
bun scripts/graph-audit.ts
```

```
✅ quality ratchet passed
new findings: 0
✅ graph audit passed: no new findings
```

Benchmark CLI smoke test (widths 4,8):

```
width     wall  items/h  vs base  prov wait  429  heavy wait  audit
4      36m 27s    32.92     0.0%       0ms    0         0ms  100.0%
8       22m 8s    54.22    39.3%     4m 11s    0       6m 7s  100.0%
recommendation: change default 4 -> 8
ROADMAP_PARALLEL_MAX: 8 (keep)
```

## Acceptance criteria evidence

| AC | Evidence |
|---|---|
| 1. Reproducible 4/6/8 report over one item set, committed in `docs/analysis/` | `docs/analysis/harness-width-8-benchmark.md`; item-set hash `4298dc4d5095e2a1`; fixed seed/epoch; determinism test compares two full runs byte-for-byte; `bun run scripts/benchmark-width.ts`. |
| Goal 5. Benchmark consumes the item-metrics JSON contract | Every `runs[]` entry is `{ run, summary, items }`; test asserts `run.summary` equals `summarizeRun(run.items)` and every item carries all six phases, so the report numbers are the metrics module's own derivation. |
| 2. Width 8 measured gain, or an explanation | 22m 8s vs 36m 27s (39.3% less wall time), 54.22 vs 32.92 items/h, 17.0% over width 6; table in the report. |
| 3. No rise in false-PASS/escaped defects; failures routed | Seeded verify failure caught and routed at all widths (`verification.failures = 1`, `retries = 1`, `escaped = 0`); audit-failure test (2 attempts, 1 fail, 6 routed, all done only after PASS, false-PASS 0); all widths report `falsePass = 0`, `escapedDefects = 0`. |
| 4. Default changed only on data; `ROADMAP_PARALLEL_MAX` and rationale documented | `recommendWidth` guard applied; `DEFAULT_ROADMAP_PARALLEL = 8`; `ROADMAP_PARALLEL_MAX = 8` comment cites the 10/12 wait figures; report has a dedicated "Why the cap stays 8" section. |
| 5. If 8 saturates, a 10–12 measurement and a cap decision are recorded | Widths 10/12 measured in the same run; saturation detector reports no wall-time plateau through 12, but the cap decision records the provider-wait explosion (16.8% / 25.3%) and keeps 8 explicitly. |
| 6. Tests cover the harness itself | 18 tests: fixed-width determinism (byte-identical full runs), item-metrics contract equality, exact slot accounting, waits/429s, scheduler order, failure routing, audit routing, saturation detection, recommendation guards, cap decision, CLI text/JSON/markdown and invalid input. |

## Limitations (honest)

The benchmark is a deterministic model, not a production wall-clock run. It
fixes item durations, models the slot-pool protocol (`harness-slot-pool` is still
planned), and assumes zero external 429s because the provider governor holds the
concurrency cap. Tokens are modeled, not metered. The report states all of this;
the default change is data-supported under those assumptions, and the provider
wait share is the first signal to re-check after the pool lands.
