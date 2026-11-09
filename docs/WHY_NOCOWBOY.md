# Why NoCowboy

> Status: the benchmark-backed section. The full narrative and the code-anchored
> feature comparison belong to the release documentation rewrite; this page
> records only what the harness benchmark supports today.

## What we claim, and what backs it

NoCowboy exists for Russian developers who cannot depend on western AI tooling.
Saying that it is better than another harness is a measurement claim, and it is
made here only where a measurement exists.

The reproducible benchmark is `docs/analysis/harness-benchmark-2026-11-09.md`
(report) and `docs/analysis/harness-benchmark-2026-11-09.json` (raw data). It
fixes the task set, the model, the sampling limits and the graders before any
run, and it publishes every failed case.

## Harness comparison (benchmark 2026-11-09)

Every row cites the same benchmark: [harness-benchmark-2026-11-09](analysis/harness-benchmark-2026-11-09.md).
A row without a model-backed measurement states the reason instead of a score.

| harness | benchmark 2026-11-09 | result |
|---|---|---|
| NoCowboy | [harness-benchmark-2026-11-09](analysis/harness-benchmark-2026-11-09.md) | runner validated; not measured with a model in this run |
| Codex | same benchmark, same date | not measured — harness not available in this environment: CLI needs an OpenAI account, provider credentials and network egress |
| Claude Code | same benchmark, same date | not measured — harness not available in this environment: needs an Anthropic account and network egress |
| Cursor | same benchmark, same date | not measured — harness not available in this environment: proprietary desktop IDE without a non-interactive CLI |
| Cline | same benchmark, same date | not measured — harness not available in this environment: VS Code extension needing a GUI extension host |
| Aider | same benchmark, same date | not measured — harness not available in this environment: needs a provider API key and network egress |
| OpenHands | same benchmark, same date | not measured — harness not available in this environment: Docker agent runtime needing images, an API key and network egress |
| Traycer | same benchmark, same date | not measured — harness not available in this environment: hosted planning product without a public non-interactive CLI |
| Kilo Code | same benchmark, same date | not measured — harness not available in this environment: VS Code/JetBrains extension needing a provider account and network egress |

**No ranking is published.** The benchmark report contains no invented numbers:
a harness either has an attested, model-backed run in the raw data, or its cell
reads `not measured — reason`. The mocked run in the published data validates the
runner and the fixtures, not a harness.

## How a harness becomes measured

A live result enters only as a `manual-recorded` file that names the harness
version, the resolved model snapshot, the sampling limits, the platform, the bun
version and a human attestation. The runner has no provider execution path. This
is what keeps a benchmark table from becoming marketing.

## What the benchmark does not settle

- Tiny fixtures do not predict long-horizon work in a large repository.
- One run per harness is not a distribution.
- Harness defaults (permissions, retries, prompting) are part of what is
  compared and are not normalised away.
- Audit and false-positive counts come from a synthetic corpus.

## Where the harness lives in code

- `scripts/bench/cli.ts` — the reproducer: `--dry-run`, `--check`, `--recorded`, `--list`.
- `scripts/bench/tasks.ts` — the fixed task set and its fingerprint.
- `scripts/bench/harnesses.ts` — the matrix and the reason each unmeasured entry has no run.
- `scripts/bench/report.ts` — the report renderer; every number is read from the raw data.
- `packages/opencode/test/nocowboy/bench/harness-benchmark.test.ts` — the contract test.
- `docs/features/docs-harness-benchmark.md` — the feature documentation.
