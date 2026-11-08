# Harness item metrics (v1.26.5)

Per-item, per-run phase metrics for the roadmap conductor. The harness now
records **when** each item passed each phase and derives throughput, wall time,
p50/p90 and the run bottleneck. This is the measurement layer the width-8
benchmark consumes; a width change without these numbers remains a belief
change.

## What changed

| File | Change |
|---|---|
| `packages/opencode/src/nocowboy/roadmap/metrics.ts` | New module: durable per-item phase records, JSON store keyed by `(run, item)`, run summary math, CLI renderer/JSON, secret redaction, audit-outcome recorder. |
| `packages/opencode/src/nocowboy/session/goal.ts` | A roadmap goal now carries a durable `runId`, generated once at run creation; a restart reuses it. |
| `packages/opencode/src/nocowboy/session/autopilot.ts` | `Autopilot.metricsRunId(goal)` resolves the run id (legacy goals fall back to a deterministic id from `createdAt`). |
| `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts` | `WorktreeRunOptions.metrics?: MetricsSink` — an optional, failure-isolated telemetry sink. |
| `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` | Instrumented public phase boundaries: `start` (claimed + worker start), `review` (worker end + review start), `approve` (review end + approve), `abort` (abandoned + explicit skipped phases), `finish` (merge span, attempt increment, merged/failed). The merge queue inherits this because its per-branch merge calls `finish`. |
| `packages/opencode/src/nocowboy/roadmap/audit.ts`, `packages/opencode/src/nocowboy/tool/roadmap-audit.ts` | Audit #2 writes `audit_at` for every merged item; PASS promotes them to `done`, FAIL returns them to `in_progress` with an explicit reason. |
| `packages/opencode/src/nocowboy/tool/worktree.ts`, `packages/opencode/src/session/prompt.ts` | Both the tool path and the harness auto-finish pass a sink bound to the active run. |
| `packages/opencode/src/cli/cmd/roadmap.ts` | New route: `nocowboy roadmap metrics [--run <id>] [--json]`. |
| `packages/opencode/test/nocowboy/roadmap/item-metrics.test.ts` | 24 tests: recording, explicit gaps, restart persistence, per-run keying, summary math, redaction, audit outcome, CLI, and an end-to-end `finish` wrapper span. |

## Data model

One record per `(run, item)`:

```ts
{
  run, item, attempt, status, blockedReason, tokens,
  phases: {
    claimed: { state, start, end },
    worker:  { state, start, end },
    review:  { state, start, end },
    approve: { state, start, end },
    merge:   { state, start, end },
    audit:   { state, start, end },
  },
  updatedAt,
}
```

`state` is one of:

- `not_run` — not reached yet (may still happen);
- `running` — started, no end yet;
- `done` — completed; the duration is measured;
- `skipped` — will never happen for this item (e.g. review of an abandoned item);
- `failed` — attempted and failed; measured but excluded from percentiles.

`tokens` is numeric usage when a caller supplies it and `null` when usage is
unavailable — the harness never fabricates a count.

**A missing phase is never a 0 ms duration.** The CLI prints `—` for a phase
with no completed samples, and the JSON keeps `p50Ms/p90Ms/totalMs: null` plus
explicit `skipped`/`notRun`/`failed`/`running` counts.

## Storage and run keying

- Path: `<project>/.nocowboy/metrics/<run>/<item>-<hash>.json` (gitignored): one directory per run, one file per item.
- Each item file embeds `run` and `item`; loading with a different expected run is rejected.
- Duplicate item ids inside one run are rejected.
- Writes are atomic (`write` + `rename`) under a per-item lock, so parallel workers cannot lose each other's phase updates and a crash cannot truncate a record.
- A run id is validated as a safe file name (`[A-Za-z0-9._-]+`, no `..`).
- New roadmap goals get `run-<epoch>-<6 hex>`; a goal persisted before this
  feature falls back to `run-legacy-<createdAt>`, so a restart cannot split one
  run into two buckets.

## CLI

```bash
# latest run, human table
nocowboy roadmap metrics

# a specific run
nocowboy roadmap metrics --run run-1760000000000-ab12cd

# machine-readable: { run, summary, items }
nocowboy roadmap metrics --run <id> --json
```

Sample:

```
run run-demo-cli
  items: 1 (1 completed, 0 active)
  wall time: 22m 0s
  throughput: 2.73 items/hour
  phases (durations from completed phases only; gaps are explicit):
    phase    n  done  skip  notrun  fail  run     p50     p90   total
    claimed  1     1     0       0     0    0     0ms     0ms     0ms
    worker   1     1     0       0     0    0  12m 0s  12m 0s  12m 0s
    review   1     1     0       0     0    0   8m 0s   8m 0s   8m 0s
    approve  1     1     0       0     0    0     0ms     0ms     0ms
    merge    1     1     0       0     0    0   2m 0s   2m 0s   2m 0s
    audit    0     0     0       1     0    0       —       —       —
  bottleneck: worker — p50 12m 0s (55% of per-item phase p50)
```

Summary math:

- **throughput** = completed items (`merged`/`done`) ÷ recorded wall time in hours;
- **wall time** = first recorded phase start → last recorded phase end/update;
- **p50/p90** = nearest-rank percentiles over completed phase durations only;
- **bottleneck** = slowest phase by p50 (where per-item work waits), with its
  share of the summed phase p50s (ties broken by p90, then lifecycle order).
  Using p50 rather than the total avoids double counting a batch-level span
  such as audit, which is repeated on every merged item of the batch.

## Width-8 benchmark consumption (AC 4)

`harness-width-8-benchmark` can run one measurement per width and compare
without parsing prose:

- `run` — identifies the measured run;
- `summary.wallMs`, `summary.throughputPerHour`;
- `summary.phases[].{phase,p50Ms,p90Ms,totalMs,samples,skipped,notRun,failed,running}`;
- `summary.bottleneck`;
- `items[]` — per-item raw phase timestamps for a diff between widths.

The contract is exercised by the JSON test in
`packages/opencode/test/nocowboy/roadmap/item-metrics.test.ts`.

The width decision this contract feeds is now measured: see
`docs/analysis/harness-width-8-benchmark.md` and
`bun run scripts/benchmark-width.ts`. Width 8 cut wall time 39.3% against width
4 on the fixed 20-item set, so `DEFAULT_ROADMAP_PARALLEL` moved to 8 while the
hard cap stayed at 8 (the 10/12 measurement is in that report).

## No PII / secrets (AC 5)

- Persisted fields are ids, enums, ISO timestamps and numeric token counts.
- The only free-form field (`blockedReason`) is passed through
  `redactSensitive()` before writing:
  - `*_TOKEN=` / `*_SECRET=` / `*_PASSWORD=` / `*_API_KEY=` assignments;
  - `Bearer <token>`;
  - long token-like strings (32+ chars);
  - email addresses;
  - `/home/<user>` and `/Users/<user>` path segments.
- No shell/verifier output, session id, environment or project path is stored automatically. A failed merge is recorded as a short category (`merge conflict`, `verification failed`, …), never as raw command output.
- Metrics write failures are swallowed (logged only): telemetry can never break
  a merge.

## Acceptance criteria evidence

| AC | Evidence |
|---|---|
| 1. Every item of a run has all phases; gaps explicit | `newItemMetrics`/`validateItemMetrics` require all six phases; `not_run`/`skipped` are distinct states; tests “records every phase…”, “marks skipped phases…”, “keeps audit pending…”. |
| 2. CLI prints throughput, wall time, p50/p90 and bottleneck | CLI test asserts all four; manual run above shows the table and JSON. |
| 3. Data survives restart; no mixing between runs | File-store restart test; two-runs-same-item test; run-mismatch and duplicate-item rejection tests. |
| 4. Usable by `harness-width-8-benchmark` | Stable `--json` shape `{run, summary, items}` documented above and asserted by the JSON test. |
| 5. No PII/secrets | `redactSensitive` unit tests + blocked-reason persistence test; merge failures are classified, not copied; storage contains no commands, session or environment data. |

## Verification

Run from `packages/opencode`:

```bash
bun test test/nocowboy/roadmap/item-metrics.test.ts
```

```
24 pass
0 fail
116 expect() calls
Ran 24 tests across 1 file.
```

Related regression suites:

```bash
bun test test/nocowboy/roadmap/item-metrics.test.ts test/nocowboy/task-worktree.test.ts test/nocowboy/roadmap-merge-queue.test.ts test/nocowboy/roadmap-audit-tool.test.ts
bun test test/nocowboy/roadmap-lifecycle.e2e.test.ts test/nocowboy/worker-sandbox.test.ts test/nocowboy/task-worktree.test.ts
```

```
126 pass, 0 fail, 824 expect() calls (first command)
75 pass, 0 fail, 474 expect() calls (second command)
```

Run from the repository root:

```bash
bun run typecheck
```

```
Tasks:    14 successful, 14 total
Time:     5.7s
```

CLI smoke test (run id `run-demo-cli`, one merged item):

```
run run-demo-cli
  items: 1 (1 completed, 0 active)
  wall time: 22m 0s
  throughput: 2.73 items/hour
  ...
  bottleneck: worker — p50 12m 0s (55% of per-item phase p50)
```

`--json` exits 0 and emits `{ "run": "run-demo-cli", "summary": {...}, "items": [...] }`.
