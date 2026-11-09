# Harness benchmark (v1.27.0)

> Roadmap item `docs-harness-benchmark` (P1). A comparison table without
> measurements is marketing; this item ships a reproducible run, the raw data and
> a report that states exactly what was and was not measured.

## What changed

| File | Change |
|---|---|
| `scripts/bench/types.ts` | Contract for the task set, a task result, a run and the published result set. A provenance field separates a mocked dry run from a human-recorded run. |
| `scripts/bench/tasks.ts` | Seven fixed tasks, one per required kind, each with a fixed model and sampling policy and a pinned task-set fingerprint. |
| `scripts/bench/harnesses.ts` | The nine-entry matrix; every entry that has no run carries the reason it has none. |
| `scripts/bench/fixtures/*` | Seven self-contained fixture repositories with a prompt, a reference solution and a hidden `check.mjs` grader. |
| `scripts/bench/fixtures.ts` | Materialize a fixture, apply the reference or negative-control patch, run the grader, parse the `BENCH_CHECK` line. |
| `scripts/bench/runner.ts` | Mocked run: applies the fixture reference patch with no model call, so it validates the pipeline and never scores a harness. |
| `scripts/bench/schema.ts` | Validation: a mocked run reporting tokens or cost is rejected as a fabricated measurement; a measured run needs an attestation and a resolved model snapshot. |
| `scripts/bench/report.ts` | Renders the published report from the raw result set alone; the metric coverage table prints `not measured — reason` in every cell without a model-backed run. |
| `scripts/bench/command.ts`, `cli.ts` | The one reproduction command, `--check`, `--recorded` and `--list`. |
| `packages/opencode/test/nocowboy/bench/harness-benchmark.test.ts` | Deterministic contract tests: task set, fixtures, matrix derivation, schema rejections, grader protocol, report rendering and the committed raw data. |
| `docs/analysis/harness-benchmark-2026-11-09.md`, `.json` | The published report and its raw data. |

## Protocol

- One task per kind: bugfix, feature, refactor, multi-file, test-writing, audit,
  codebase Q&A.
- Every task ships the same starting repository, prompt and hidden grader to
  every harness in the matrix.
- One provider-qualified model and one sampling policy per task. The snapshot
  field is `resolve-at-run` in the protocol; a recorded run must replace it with
  the snapshot the provider served, so two runs are comparable only when their
  snapshots match.
- Grading is mechanical: the hidden grader prints one `BENCH_CHECK` line with
  per-check results. A missing or unparsable line is a failure, never a pass.
- The audit task matches findings on file and issue id and counts anything else
  as a false positive, so it cannot be won by reporting everything.
- The test-writing task runs the produced suite against the reference
  implementation and against six mutants; a suite that never fails scores zero.

## One command



`--dry-run` writes the raw JSON and the report, and fails if any reference
solution does not pass or if the negative control passes. `--check` re-parses the
raw data, re-derives the matrix and the failure list, verifies the payload hash
and compares the report byte for byte.

## What the committed run measures

The committed report contains no model-backed measurement. It contains:

- the fixed protocol, task-set snapshot and fingerprint;
- a mocked run that applies each reference patch and passes all checks;
- a negative control that applies a deliberately wrong patch and must fail,
  which proves the grader can detect a wrong answer;
- the explicit reason every other harness has no run.

Every harness cell without a model run reads `not measured — reason` in the
metric coverage table. No ranking is claimed.

## Recording a real run

There is no provider execution path in the runner. A live result enters through
a `manual-recorded` JSON file: it must name the harness version, the resolved
model snapshot, the sampling limits, the platform, the bun version, and a human
attestation. Anything less is refused, not published.

## Tests



The test is deterministic and offline: it validates the task set, the fixtures,
the matrix derivation, the schema rejections and the committed report against
its raw data. It never runs a model.

## Limitations

- Fixtures are tiny, self-contained repositories. They measure task discipline,
  not long-horizon work in a large codebase.
- A single run per harness is recorded. No variance or significance is claimed.
- Audit and false-positive counts come from a synthetic corpus and do not
  extrapolate to a real codebase.
- Harness behaviour (permissions, retries, prompting) is part of what is
  compared and is not normalised away by the protocol.
