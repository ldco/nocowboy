# False-positive containment — a rule must earn the right to block

## Why

The 1.23.0 review found real false positives in blocking rules: Python
annotations (`list[int]`, `Dict | None`), a `.js` specifier imported from
TypeScript, generic `Tool.define<…>`, an inline `permission:` binding, and the
Nest / `api` receivers. One false `critical` destroys trust faster than ten
misses. A rule that has not proven silence on clean code therefore must not be
able to fail a merge.

## What ships

| Piece | File | Responsibility |
|---|---|---|
| Clean corpus | `packages/opencode/src/nocowboy/audit/precision/corpus.json` | 31 cases: 16 clean reference snippets (FastAPI/Python, Nest/TS, plain TS, Go, Rust) and 15 adversarial defect snippets, one per blocking rule. |
| Corpus loader | `.../precision/corpus.ts` | Validates the JSON at load time and exposes the typed `CLEAN_CORPUS`. Data lives in JSON because the audit scans its own source: an `export const` or `password: "…"` inside a TS string would be read as a real export or a hardcoded secret. |
| Scanner | `.../precision/scan.ts` | Runs the shipping adapters: `scanBoundaryFiles`, `scanSource` and `auditContractTree`. No copies of rule logic. Memoized for the merge gate. |
| Precision report | `.../precision/report.ts` | Per rule: `hits`, `confirmed`, `false`, `fpRate`, `posture`, `blocking`, `downgraded`. Text renderer and stable JSON payload. |
| Policy | `.../precision/policy.ts` | The only list of blocking rules, each with clean-corpus case ids and an FP budget of 0. |
| Containment | `.../precision/containment.ts` | Rewrites a rule's findings to `confidence: "hypothesis"` and produces the ratchet predicate that keeps them out of `blockers`. |
| Registration gate | `.../precision/registration.ts` | Proves every policy rule is registered as blocking, every declared case exists and is clean, and the rule still produces no finding on it. Rejects a registered blocking rule that bypassed the policy. |
| Registry integration | `.../audit/registry.ts` | `AuditRule` gains `blocking` + `cleanCorpus`; `register()` refuses `blocking: true` without a clean-corpus case id; `coreRegistry()` layers the policy onto `CORE_RULES`. |
| Merge gate | `.../audit/ratchet.ts`, `.../audit/workflow.ts` | `evaluateRatchet` accepts a `blocks` predicate; the workflow measures the corpus, contains findings and passes the gate. A contained rule exits 0. |
| CLI | `packages/opencode/src/cli/cmd/audit.ts` | `audit precision [--json] [--gate]`; `audit rules` now prints a `blocking` column. |
| Contract fix | `.../audit/contract/files.ts` | NodeNext `.js` specifiers resolve to the `.ts` source; this was the one remaining named FP class and is now covered by `ts-js-specifier`. |

## How the gate works

1. `coreRegistry()` registers every catalog rule. A rule that appears in
   `BLOCKING_RULE_POLICY` is annotated with `blocking: true` and its case ids.
2. `scanCleanCorpus()` scans the real adapters over the corpus. A finding on a
   clean case is a false positive; a finding on a defect case is confirmed only
   if the case declared that rule.
3. `buildPrecisionReport()` aggregates. A blocking rule with any false finding
   is downgraded to `hypothesis`.
4. `runAuditWorkflow()` calls `containFindings()` (visible, confidence lowered)
   and passes `createRatchetGate()` to `evaluateRatchet()`. A downgraded rule is
   reported under `non-blocking` and does not change the exit code.
5. `assertBlockingCoverage()` is the registration gate. It runs on demand from
   `audit precision --gate` and in the precision tests.

Containment can only downgrade. A rule that never appears in the precision
report keeps the existing severity-based ratchet, so this layer cannot silently
disable an unmeasured rule.

## Running it

```bash
cd packages/opencode

# Human-readable per-rule precision table.
bun run --conditions=browser src/index.ts audit precision

# Machine-readable payload (hits / confirmed / false / fpRate / posture).
bun run --conditions=browser src/index.ts audit precision --json

# CI gate: exit 1 when a blocking rule lacks passing clean-corpus evidence.
bun run --conditions=browser src/index.ts audit precision --gate
```

Tests:

```bash
cd packages/opencode
bun run typecheck
bun run test nocowboy/audit/precision
bun run test audit
```

## Acceptance criteria → evidence

1. **Every blocking rule has a clean-corpus test.**
   `corpus.test.ts › every policy rule is registered as blocking with the
   declared cases` walks `coreRegistry()`; `corpus.test.ts › the shipped
   registry and corpus pass the registration gate` runs
   `assertBlockingCoverage()` over the real scan.
2. **A known FP fixture fails on the clean corpus.**
   `corpus.test.ts › every clean case yields no finding from the shipping
   adapters` fails if any of the 1.23.0 classes regress (the cases are named in
   `the corpus covers the stacks and FP classes named by the 1.23.0 review`).
   `report.test.ts › a known false positive turns the report red and downgrades
   the rule` injects an FP and proves the classifier actually catches it, so the
   green result is not vacuous.
3. **Precision report is built and printed.**
   `report.test.ts › prints one row per rule with hits, confirmed and false`;
   `cli.test.ts › prints the per-rule precision table` and `--json prints the
   machine-readable precision report` exercise the CLI renderer.
4. **FP > 0 does not block.**
   `report.test.ts › a contained finding is reported as a hypothesis, not a
   blocker` asserts `evaluateRatchet` yields no blockers and `exitCode === 0`;
   `containment never turns off an unmeasured rule` and the control test keep
   the gate honest.
5. **Blocking without clean-corpus evidence is rejected.**
   `registration.test.ts › a blocking rule without a clean-corpus case throws at
   register time`; the gate suite rejects an unknown case, a dirty case, a
   policy rule that is not registered, and a registered blocking rule absent
   from the policy. `audit precision --gate` exposes the same gate to CI.

## Residual risks

- The corpus is curated, not sampled from external projects. It pins the known
  1.23.0 classes and the security rules that gate today; a future FP in a
  pattern nobody wrote a case for is not caught until a case is added. The
  policy forces every new blocking rule to add one.
- Detection is deterministic and text/AST based. A clean case proves the rule
  is silent on that snippet, not that it is sound for every dialect of a
  framework.
- The precision measurement runs on every audit workflow invocation. The
  default scan is memoized per process and is small, but it loads the Python,
  Go and TypeScript packs regardless of the project's languages.
- `contract/*` rules are language-independent (`language: "any"`); their report
  rows aggregate under `any`, so per-adapter-language breakdown is not shown.
