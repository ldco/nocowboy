# Code-quality audit domain

> Part of the audit contract for v1.26.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/rules/code-quality.ts`,
> `code-quality-text.ts`, `code-quality-report.ts` and
> `packages/opencode/src/nocowboy/audit/semantic/code-quality.ts`.

## Description

"Code best practices" is a domain, not one linter and not only god files. The
domain maps seven required categories onto concrete checks. Existing detectors
are referenced by rule id and reused — nothing is reimplemented:

| category | checks (reused unless marked **new**) | corpus case |
|---|---|---|
| structure | `structure/file-length`, `structure/function-length`, `structure/cyclomatic-complexity`, `duplication/normalized-ast`, `graph/import-cycles`, `graph/layer-violations` | `cq-ts-structure-clean`, `cq-ts-structure-defect` |
| reliability | `quality-ratchet/empty-catch-uncommented`, `quality-ratchet/floating-promise`, `quality-ratchet/unawaited-async-call`, `quality-ratchet/spawn-without-cleanup`, `quality-ratchet/listener-without-removal`, `quality-ratchet/timer-without-clear`, `semantic/*` | `cq-ts-reliability-clean`, `cq-ts-reliability-defect`, `cq-ts-reliability-resource` |
| types and contracts | `quality-ratchet/as-any`, `quality-ratchet/non-null-assertion` | `cq-ts-types-clean`, `cq-ts-types-defect` |
| tests | **`code-quality/flaky-test`**, `renar/pos-without-neg`, `renar/surviving-mutant` | `cq-ts-tests-clean`, `cq-ts-tests-defect` |
| documentation | **`code-quality/stale-todo`**, `asset/markdown-broken-link`, `asset/markdown-stale-reference` | `cq-ts-docs-clean`, `cq-ts-docs-defect` |
| cleanliness | `graph/dead-exports`, `graph/unreachable-symbols`, **`code-quality/magic-number`** | `cq-ts-cleanliness-clean`, `cq-ts-cleanliness-defect` |
| per-language | `language/typescript/*`, `language/python/*`, `language/go/*` (the existing stack packs) | `ts-pack-clean`, `py-pack-clean`, `go-pack-clean` |

The three **new** deterministic rules fill real gaps; they do not duplicate an
existing detector:

- `quality-ratchet/empty-catch-uncommented` is now a real rule too: the text
  detector moved into `code-quality-text.ts` and `scripts/quality-ratchet.ts`
  imports it, so the audit and the pre-commit ratchet cannot drift.
- `quality-ratchet/as-any` is detected by the same shared text helper.
- `code-quality/flaky-test` flags `Bun.sleep` and `Math.random` **only in test
  files**. Raw timers are excluded because they are the normal way to drive
  fake timers.
- `code-quality/stale-todo` scans comment lines only, so a `TODO` inside a
  string literal is not a source defect.
- `code-quality/magic-number` flags an integer `>= 10` used directly in a
  comparison expression via the TypeScript syntax tree; a named constant is
  clean.

### Semantic share

`packages/opencode/src/nocowboy/audit/semantic/code-quality.ts` adds the
semantic vocabulary the deterministic rules cannot prove: architecture and
module boundaries, error paths, concurrency/resource lifetime, test quality
and API contracts. Its section is injected into the existing semantic prompt;
the validator still forces `confidence: "hypothesis"` and the adversarial
verifier is still the only component that can confirm a claim.

### Report section

`buildCodeQualityReport` aggregates findings per category; a category is
`blocking` only when one of its checks is a clean-corpus precision rule that has
not been downgraded. `renderCodeQualitySection` emits `## Code quality` into the
release/full report via `release-report.ts`. Unsupported languages are rendered
explicitly, never treated as clean. The full workflow runs the pass only when
`codeQuality: true` (the full/release report path sets it), so a merge gate does
not pay for a report-only scan.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| Every category has a check and a corpus case | `CODE_QUALITY_CATEGORIES` requires non-empty `checks` and `corpus`; `code-quality.test.ts` resolves every corpus id and every check against `categoryForRule`. |
| God files/functions detected | `cq-ts-structure-defect` (200-line file → `structure/file-length`); `scanCodeQualityProject` test (long function → `structure/function-length`). |
| Duplication detected | Reused `duplication/normalized-ast`; existing `test/nocowboy/audit/duplication/duplication.test.ts`; category mapping tested in `code-quality.test.ts`. |
| Empty catches detected | `cq-ts-reliability-defect` → `quality-ratchet/empty-catch-uncommented`; explained catch remains clean. |
| Resource leaks detected | `cq-ts-reliability-resource` → `quality-ratchet/timer-without-clear`. |
| Flaky tests detected | `cq-ts-tests-defect` → `code-quality/flaky-test`; deterministic test remains clean. |
| Blocking only at false positives 0 | `BLOCKING_RULE_POLICY` entries for `quality-ratchet/empty-catch-uncommented` and `code-quality/flaky-test` with `fpBudget: 0`; `assertBlockingCoverage` + `buildPrecisionReport(...).false === 0` in `code-quality.test.ts`. |
| Report has a code-quality section | `renderCodeQualitySection` tested directly and `release-report.test.ts` requires `## Code quality`. |
| Tests per category | One `describe` per category in `code-quality.test.ts`. |
| Unsupported language is `unchecked` | `cq-rust-unsupported`; `scanCodeQualitySources` test asserts `{ language: "rust", files: 1, reason: "unsupported-language" }`; workflow integration asserts the report carries it. |

## Corpus cases

Fourteen `kind: "quality"` cases were added to
`packages/opencode/src/nocowboy/audit/precision/corpus.json`. The precision
scanner (`precision/scan.ts`) runs the same `scanCodeQualitySources` used by the
report, so a corpus case cannot be proven by a copy of the detector. The
precision report stays at zero false positives; the existing corpus test pins
the new defect-case count (22).

## Unsupported languages in this repository

`PACK_LANGUAGES` currently covers `go`, `python` and `typescript`. A scan of
this tree reports the remaining source languages as unchecked:

- `shell` — 10 files
- `rust` — 1 file

Both are reported in the code-quality section with reason
`unsupported-language`; neither is counted as clean.

## Baseline update

`scripts/audit-baseline.json` gained three `graph/dead-exports` entries for
`packages/opencode/src/session/router.ts` (`RouteDropReason`, `RouteVerdict`,
`HandoffTargetResolution`). They are pre-existing on this branch (the graph
audit fails on the branch base without this feature) and were accepted through
the normal graph-baseline ratchet. The new code-quality module adds **no** graph
findings; every internal helper is either imported by another source module or
not exported.

## How to run

```bash
cd packages/opencode
bun run typecheck
bun run script/test-runner.ts nocowboy/audit
```

The focused suite:

```bash
cd packages/opencode
bun run script/test-runner.ts audit/code-quality
```

To see the section on a real tree:

```bash
bun scripts/audit-full-report.ts --date 2026-11-08
```

## Files

- `packages/opencode/src/nocowboy/audit/rules/code-quality.ts`
- `packages/opencode/src/nocowboy/audit/rules/code-quality-text.ts`
- `packages/opencode/src/nocowboy/audit/rules/code-quality-report.ts`
- `packages/opencode/src/nocowboy/audit/semantic/code-quality.ts`
- `packages/opencode/src/nocowboy/audit/{registry,workflow,release-report,full-report}.ts`
- `packages/opencode/src/nocowboy/audit/precision/{corpus,corpus.json,policy,scan}.ts`
- `packages/opencode/src/nocowboy/audit/semantic/prompt.ts`
- `scripts/quality-ratchet.ts`
- `packages/opencode/test/nocowboy/audit/code-quality/code-quality.test.ts`
- `packages/opencode/test/nocowboy/audit/precision/corpus.test.ts`
- `packages/opencode/test/nocowboy/audit/release-report.test.ts`
- `scripts/audit-baseline.json`
