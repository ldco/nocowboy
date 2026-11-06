# RENAR/SENAR invariants and audit-quality metrics

> Part of the audit contract for v1.23.0. Human-readable counterpart of
> `packages/opencode/src/nocowboy/audit/rules/renar.ts` and
> `packages/opencode/src/nocowboy/audit/metrics/`.

## Description

RENAR/SENAR are requirements and process methodologies with no tooling. Their
measurable invariants close gaps the harness audit did not cover: positive tests
without negative ones, tests that pass against broken code, scope creep, and no
measurement of the audit's own quality.

This feature implements three deterministic rules and a persisted metrics
pipeline:

| Rule | Finding | Severity |
|---|---|---|
| RENAR Rule 4 | a spec with positive cases but no negative case | `critical` |
| RENAR Rule 4 | a spec with no positive case | `warning` |
| RENAR Rule 5 | a mutant survived its targeted test | `critical` |
| RENAR Rule 5 | a changed file has no effective spot-check | `warning` |
| SENAR scope | a changed file outside the declared task scope | `error` |

All findings are ordinary `AuditFinding` values, so `dedupeFindings`,
`toSarif`, `renderText` and `applyLanguageCoverage` work without a special case.

### Why `language: "any"`

These are process invariants, not syntax rules. They apply to a repository
regardless of the language of the changed file. The finding therefore uses the
registered language id `any` and keeps the real artefact in `path`. Emitting the
source file's language would make the versioned registry classify the finding as
"unknown language" even though a rule covers it.

## Rule 4 — positive/negative test-case pairing

`checkTestCasePairing(specs)` accepts a spec with explicit cases:

```ts
interface SpecVerification {
  id: string          // roadmap feature id or SR id
  path: string        // spec/verify declaration
  line?: number
  cases: VerificationCase[]  // { kind: "positive" | "negative", title?, path?, line? }
}
```

- A positive-only spec yields one `critical` finding
  (`renar/test-case-pairing`) with evidence naming the positive cases and a
  repro instructing the author to add a negative case.
- A positive + negative pair is clean.
- A negative-only spec yields a `warning` for the missing positive case.
- An empty spec reports both halves.
- Findings are deduplicated by stable id, so duplicate spec entries cannot
  produce duplicate findings.

## Rule 5 — mutation spot-check

`checkMutationSpotCheck(input)` takes the changed files, mutants generated for
them, and an injectable `MutationRunner`:

```ts
interface MutationRunner {
  run(mutation: Mutation): MutationResult | Promise<MutationResult>
}

type MutationVerdict = "killed" | "survived" | "no-tests" | "invalid"
```

- `killed` — the targeted test failed against the mutant; the test checks
  behaviour. Clean.
- `survived` — the test passed against a broken program. A `critical`
  `renar/mutation-survived` finding.
- `no-tests` / `invalid` / a runner exception — a `renar/spot-check-missing`
  warning, with the reason in evidence. A crashed runner never crashes the audit.
- Mutants outside the changed files are ignored: Rule 5 audits the task diff.
- A changed file with no mutant is a spot-check gap unless a manual attestation
  covers it.
- A manual `SpotCheckAttestation` (`by`, ISO `at`, covered `files`, positive
  `checked`) is the fallback when no runner is supplied. It cannot erase a
  concrete surviving mutant: automated evidence outranks an attestation.

### Production runner

`createCommandMutationRunner` is the default implementation. Both the
filesystem and the test command are injectable, so the runner itself is tested
without a repository or a real suite:

```ts
createCommandMutationRunner({
  root,
  fs?: { read, write },
  run?: ({ mutation, absolutePath }) => { exitCode, output },
})
```

Safety properties:

- the `find` fragment must occur **exactly once**; an ambiguous fragment is
  `invalid` and never applied;
- the original file is restored in a `finally` block;
- a failed restore is returned as `invalid` instead of being swallowed — a
  mutation tool must never leave the worktree broken;
- test output kept in `detail` is bounded (4000 chars by default).

## Scope creep

`checkScopeCreep({ changedFiles, scope, taskId })` matches every changed file
against the task's `include` globs (minus `exclude`). An unmatched file is an
`error` `renar/scope-creep` finding with the file path, the scope patterns and
`git diff --name-only` as repro.

The glob compiler supports `**` (spanning directories, including zero),
`*` (one path segment), `?`, and a trailing slash as `dir/**`. Windows
separators and leading `./` are normalized; duplicate paths are collapsed. An
empty include list is rejected rather than reporting every file.

## Audit-quality metrics

Metrics are derived from persisted run records:

```ts
interface AuditRunRecord {
  id: string
  at: string                 // ISO-8601
  verdict: "pass" | "fail"
  findings: number           // FPSR denominator
  falsePositives: number     // FPSR numerator
  escapedDefects: number     // DER numerator
  caughtDefects: number      // DER denominator component
  adversarialTotal: number   // ADR denominator
  adversarialConfirmed: number // ADR numerator
}
```

| Metric | Formula | Direction |
|---|---|---|
| DER — defect escape rate | `escapedDefects / (escapedDefects + caughtDefects)` | lower is better |
| ADR — adversarial detection rate | `adversarialConfirmed / adversarialTotal` | higher is better |
| FPSR — false positive share rate | `falsePositives / findings` | lower is better |

A zero denominator yields `null`, never a misleading `0`. Every ratio keeps its
numerator and denominator so a report can show `1/4`, not only `25%`.

### History, trend and baseline

`AuditMetricsHistory` wraps a store:

- `createMemoryHistoryStore(seed?)` for tests and one-shot reports;
- `createFileHistoryStore(path)` for the CLI. The file format is
  `{ "version": 1, "runs": [...] }`; a missing file is an empty history, and a
  bare array is accepted on read.

Recording validates at the trust boundary (non-negative integers,
`falsePositives <= findings`, `adversarialConfirmed <= adversarialTotal`, ISO
timestamp, no unknown fields) and refuses a duplicate run id — a retried run
must not double-weight the trend. File writes use write-then-rename so a crash
cannot truncate history.

`buildMetricsReport(runs, { runId?, baselineWindow? })`:

- `current` is derived from the selected run (latest by default);
- `baseline` is the arithmetic mean of up to `baselineWindow` (default 5) runs
  immediately before it;
- `comparison[key]` carries `current`, `baseline`, `delta` and a `trend` of
  `improving | worsening | stable | unknown`, using each metric's direction.

## Report and CLI

The text report appends the metrics block (current values, counts, baseline and
trends):

```text
nocowboy audit report --metrics .nocowboy/audit/metrics.json
```

With `--json`, the metrics travel in the SARIF run property bag
(`runs[0].properties.auditMetrics`) so the document remains valid SARIF 2.1.0.
A malformed history file fails with a diagnostic and exit code 1.

## Verification

```text
bun run typecheck
bun run --cwd packages/opencode test nocowboy/audit/metrics
```

`test/nocowboy/audit/metrics/renar.test.ts` proves Rule 4, Rule 5 (including
the production runner's apply/kill/restore path) and scope creep.
`test/nocowboy/audit/metrics/metrics.test.ts` proves the formulas, baseline
window, trend direction, persistence round-trip, duplicate rejection, and the
text/SARIF report integration. No test spawns a real test suite: the runner is
injected in every mutation test.
