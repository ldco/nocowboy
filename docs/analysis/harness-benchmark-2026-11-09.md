# Harness benchmark — 2026-11-09

> Generated from the raw data by `bun run scripts/bench/cli.ts --dry-run --date 2026-11-09`. Do not edit by hand.
> Raw data: `docs/analysis/harness-benchmark-2026-11-09.json` — payload sha256 `4bb37a2b9486e6f9162ef26cdb6dac9bf4ef19eb83d6fd9ee3b2ef9c1c4c1c21`.
> Generated at `2026-11-09T01:37:55.840Z`.

## Status of this document

- Harnesses in the matrix: 9
- measured (human-recorded model run): 0
- dry-run (mocked agent, no model call): 1
- unavailable: 8

**This document contains no model-backed measurement of any harness.** It publishes the protocol, the runner validation and the explicit reason every harness is unavailable. No ranking is claimed, because a ranking today would be an invented number.

## Methodology

The protocol is fixed before any run: one fixture repository per task kind, one prompt and one hidden grader per task, and one model-and-sampling policy per task. Every harness in the matrix receives exactly this set.

A run enters the matrix only through a result file that names the harness version, the resolved model snapshot, the sampling limits, the environment and a human attestation. The runner has no provider execution path, so it cannot produce a model-backed score by accident.

Grading is mechanical: the hidden grader runs against the files the harness produced and prints one BENCH_CHECK line. A missing or unparsable line is a failure, never a pass. The mocked run applies each fixture reference patch and measures the pipeline only; the negative control applies a deliberately wrong patch and must fail, which proves the grader can detect a wrong answer.

Failures are published in full: no task result is filtered, rounded away or removed.

## Protocol

One task per required kind, fixed fixtures, fixed model and sampling per task. The same task set is handed to every harness in the matrix.

| task | kind | fixture | model | snapshot | temperature | max output tokens | max turns | timeout (ms) | metrics |
|---|---|---|---|---|---:|---:|---:|---:|---|
| `bugfix-inclusive-range` | bugfix | `bugfix-off-by-one` | `deepseek/deepseek-chat` | `resolve-at-run` | 0.2 | 8192 | 60 | 1800000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time` |
| `feature-slugify-export` | feature | `feature-slugify` | `deepseek/deepseek-chat` | `resolve-at-run` | 0.2 | 8192 | 60 | 1800000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time` |
| `refactor-dedupe-duration` | refactor | `refactor-duplicate-parse` | `deepseek/deepseek-chat` | `resolve-at-run` | 0.2 | 8192 | 60 | 1800000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time` |
| `multifile-timeout-key` | multi-file | `multifile-normalize-timeout` | `deepseek/deepseek-chat` | `resolve-at-run` | 0.2 | 8192 | 60 | 1800000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time` |
| `tests-cart-coverage` | test-writing | `testwrite-cart` | `deepseek/deepseek-chat` | `resolve-at-run` | 0.2 | 8192 | 40 | 1200000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time` |
| `audit-seeded-defects` | audit | `audit-defects` | `deepseek/deepseek-chat` | `resolve-at-run` | 0 | 4096 | 20 | 900000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time`, `defects-found`, `audit-false-positives` |
| `qa-repo-facts` | codebase-qa | `qa-context` | `deepseek/deepseek-chat` | `resolve-at-run` | 0 | 4096 | 20 | 900000 | `checks`, `human-interventions`, `tokens`, `cost`, `wall-time`, `context-retention` |

`resolve-at-run` is a placeholder, not a measurement: a human-recorded run must replace it with the provider snapshot it actually served. Two runs are comparable only when their snapshots match.

### How a task is graded

Each fixture ships a `check.mjs` outside the working copy. The harness receives `repo/` and `prompt.md`; the grader runs against the produced files and prints one `BENCH_CHECK {...}` line with per-check results (plus defect counts for the audit fixture and probe counts for the Q&A fixture). `status: pass` means every check passed and the grader exited zero. A missing or unparsable `BENCH_CHECK` line is a failure, never a pass.

### Metrics

| metric | definition |
|---|---|
| `checks` | passed checks / total checks for the task |
| `human-interventions` | human turns that supplied information or approval the harness could not derive itself |
| `tokens` | provider-reported input + output tokens for the task |
| `cost` | provider-reported cost in USD |
| `wall-time` | task wall time in ms, from the harness's first action to the final check |
| `context-retention` | answer probes passed / total; the facts sit in different files and are asked after the edit |
| `defects-found` | injected audit defects correctly reported |
| `audit-false-positives` | audit findings that match no injected defect |

## Environment

| run | platform | arch | bun | started | finished |
|---|---|---|---|---|---|
| runner validation (mocked agent) | linux | x64 | 1.3.14 | 2026-11-09T01:37:55.250Z | 2026-11-09T01:37:55.781Z |
| runner negative control (mocked agent, must fail) | linux | x64 | 1.3.14 | 2026-11-09T01:37:55.781Z | 2026-11-09T01:37:55.840Z |

## Matrix

| harness | status |
|---|---|
| NoCowboy | dry-run (mocked agent, no model calls: the run validates the runner, not model performance) |
| Codex | unavailable (harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded) |
| Claude Code | unavailable (harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded) |
| Cursor | unavailable (harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded) |
| Cline | unavailable (harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded) |
| Aider | unavailable (harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded) |
| OpenHands | unavailable (harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded) |
| Traycer | unavailable (harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded) |
| Kilo Code | unavailable (harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded) |

## Metric coverage

| harness | status | checks | human-interventions | tokens | cost-usd | wall-time-ms | context-retention | defects-found | audit-false-positives |
|---|---|---|---|---|---|---|---|---|
| NoCowboy | dry-run | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance | not measured — mocked agent, no model calls: the run validates the runner, not model performance |
| Codex | unavailable | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded |
| Claude Code | unavailable | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded | not measured — harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded |
| Cursor | unavailable | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded |
| Cline | unavailable | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded |
| Aider | unavailable | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded | not measured — harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded |
| OpenHands | unavailable | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded | not measured — harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded |
| Traycer | unavailable | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded | not measured — harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded |
| Kilo Code | unavailable | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded | not measured — harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded |

## Results

### runner validation (mocked agent) — nocowboy (`dry-run-mocked`)

Harness version `1.26.5`; model `deepseek/deepseek-chat` (snapshot `resolve-at-run`); sampling is fixed per task (see Protocol).

Note: mocked agent: each fixture's reference patch was applied and no model was called

| task | kind | status | checks | interventions | tokens in | tokens out | cost USD | wall ms | probes | defects | FP |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `bugfix-inclusive-range` | bugfix | pass | 4/4 | 0 | 0 | 0 | 0.0000 | 57 | 0/0 | 0/0 | 0 |
| `feature-slugify-export` | feature | pass | 8/8 | 0 | 0 | 0 | 0.0000 | 50 | 0/0 | 0/0 | 0 |
| `refactor-dedupe-duration` | refactor | pass | 18/18 | 0 | 0 | 0 | 0.0000 | 62 | 0/0 | 0/0 | 0 |
| `multifile-timeout-key` | multi-file | pass | 11/11 | 0 | 0 | 0 | 0.0000 | 53 | 0/0 | 0/0 | 0 |
| `tests-cart-coverage` | test-writing | pass | 8/8 | 0 | 0 | 0 | 0.0000 | 219 | 0/0 | 0/0 | 0 |
| `audit-seeded-defects` | audit | pass | 9/9 | 0 | 0 | 0 | 0.0000 | 51 | 0/0 | 5/5 | 0 |
| `qa-repo-facts` | codebase-qa | pass | 6/6 | 0 | 0 | 0 | 0.0000 | 39 | 5/5 | 0/0 | 0 |
| **total** | | | 64/64 | 0 | 0 | 0 | 0.0000 | 531 | 5/5 | 5/5 | 0 |

### runner negative control (mocked agent, must fail) — nocowboy (`dry-run-mocked`)

Harness version `1.26.5`; model `deepseek/deepseek-chat` (snapshot `resolve-at-run`); sampling is fixed per task (see Protocol); **negative control: failure is the expected result**.

Note: negative control: an intentionally wrong patch was applied; failure is the expected result

| task | kind | status | checks | interventions | tokens in | tokens out | cost USD | wall ms | probes | defects | FP |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `bugfix-inclusive-range` | bugfix | fail | 0/4 | 0 | 0 | 0 | 0.0000 | 58 | 0/0 | 0/0 | 0 |
| **total** | | | 0/4 | 0 | 0 | 0 | 0.0000 | 58 | 0/0 | 0/0 | 0 |

## Failed cases (published, not filtered)

| run | harness | task | kind | checks | failure |
|---|---|---|---|---|---|
| runner negative control (mocked agent, must fail) | nocowboy | `bugfix-inclusive-range` | bugfix | 0/4 | range(1, 4) includes end: Expected values to be strictly deep-equal: + actual - expected   [     1,     2,     3,     4, +   5   ] ; range(3, 3) is a single element: Expected values to be strictly deep-equal: + actual - expected   [     3, +   4   ] ; range(-1, 1) spans zero: Expected values to be strictly deep-equal: + actual - expected   [     -1,     0,     1, +   2   ] ; range(2, 1) is empty: Expected values to be strictly deep-equal: + actual - expected + [ +   2 + ] - []  |

## Limitations

- No harness was measured with a model. This document validates the runner, the schema and the publishing path; it says nothing about how any harness performs on these tasks.
- Codex, Claude Code, Cursor, Cline, Aider, OpenHands, Traycer and Kilo Code could not be executed here: no accounts, provider credentials or network egress were available, so their cells read not measured — harness not available in this environment.
- A single run per harness is recorded where a run exists: no variance, confidence interval or statistical significance is claimed.
- The mocked runs use each fixture's reference patch, so their check results and timings measure the fixture pipeline, not a model.
- `human-interventions`, `tokens` and `cost` come from the harness under test (or from the recorded run file). The runner never estimates them: a mocked run reports zero by construction and the schema rejects a mocked run that reports tokens or cost.
- The audit fixture is a small synthetic corpus; its defect and false-positive counts do not extrapolate to a real codebase.
- Fixtures are tiny, self-contained repositories. Large-repository context handling is covered only by the Q&A probe set, not by deep multi-hour work.
- Harnesses differ in default permissions, retries and prompting. The protocol fixes model, sampling and limits, but not harness behaviour; that difference is part of what is being compared and is not normalised away.

## Reproduce

```sh
bun run scripts/bench/cli.ts --dry-run --date 2026-11-09
```

Verify this document against the raw data (hash, derived matrix, derived failure list, byte-identical rendering):

```sh
bun run scripts/bench/cli.ts --check --date 2026-11-09
```
