# RENAR/SENAR invariants and audit-quality metrics

> Part of the audit contract for v1.23.0. Human-readable counterpart of
> `packages/opencode/src/nocowboy/audit/rules/renar.ts`,
> `packages/opencode/src/nocowboy/audit/rules/mutation-runner.ts`, and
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
| RENAR Rule 4 | a verify set with positive cases but no negative case (`renar/pos-without-neg`) | `critical` |
| RENAR Rule 5 | a mutant survived its mapped test (`renar/surviving-mutant`) | `critical` |
| RENAR Rule 5 | a changed file has no effective spot-check (`renar/spot-check-missing`) | `warning` |
| SENAR scope | a changed file outside the declared task scope (`renar/scope-creep`) | `error` |

All findings are ordinary `AuditFinding` values, so `dedupeFindings`,
`toSarif`, `renderText` and `applyLanguageCoverage` work without a special case.

### Why `language: "any"`

These are process invariants, not syntax rules. They apply to a repository
regardless of the language of the changed file. The finding therefore uses the
registered language id `any` and keeps the real artefact in `path`. Emitting the
source file's language would make the versioned registry classify the finding as
"unknown language" even though a rule covers it.

## Rule 4 — `renar/pos-without-neg`

`checkPosWithoutNeg(specs)` accepts a feature/spec and its verify set:

```ts
interface VerifySetSpec {
  id: string                 // roadmap feature id or SR id
  path: string               // spec/verify declaration
  line?: number
  verify: (VerifyDirective | string)[]
}

interface VerifyDirective {
  type?: string              // "test" | "cmd" | "typecheck" | "file" | ...
  path?: string
  pattern?: string
  command?: string
  case?: "positive" | "negative"   // explicit AC marker
  negative?: boolean               // legacy explicit marker
}
```

### Deterministic negative-case convention

A directive participates in Rule 4 when:

- `type: "test"`;
- it carries an explicit marker (`case` or `negative`);
- or it is a `cmd`/legacy string command that runs a test (the word `test`).

Classification order:

1. **Explicit marker wins.** `case: "negative"` / `case: "positive"`, or the
   legacy `negative: true` / `negative: false`. This is the explicit AC marker
   and always overrides the name convention.
2. **Marker in the path, command or pattern.** The combined string is
   lowercased and tested for the substrings `neg`, `failure`, `reject`,
   `invalid` (`NEGATIVE_CASE_MARKERS`).
3. Otherwise the case is positive.

The convention is a substring match, not a word match. A test file named
`negotiation.test.ts` therefore reads as negative; use
`case: "positive"` to opt out explicitly. A `cmd` such as
`bun run typecheck` is not a test case at all.

Behaviour:

- at least one positive and no negative → one `critical` finding;
- positive + negative pair → clean;
- no positive case → clean for this rule (there is no positive case to pair);
- findings are deduplicated by stable id.

The evidence names the positive directives and repeats the convention, so a
reader can fix the verify set without opening this document.

## Rule 5 — `renar/surviving-mutant`

`checkMutationSpotCheck(input)` takes the changed files, deterministic mutants
generated for them, and an injectable `MutationRunner`:

```ts
interface Mutation {
  id: string
  kind: "operator" | "boolean" | "literal"
  path: string
  line: number
  find: string          // must occur exactly once in the file
  replace: string
  testCommand: string   // mapped test, e.g. "bun test test/foo.test.ts"
}

interface MutationRunner {
  run(mutation: Mutation): MutationResult | Promise<MutationResult>
}

type MutationVerdict = "killed" | "survived" | "no-tests" | "invalid"
```

- `killed` — the mapped test failed against the mutant; the test checks
  behaviour. Clean.
- `survived` — the test passed against a broken program. A `critical`
  `renar/surviving-mutant` finding.
- `no-tests` / `invalid` / a runner exception — a `renar/spot-check-missing`
  warning, with the reason in evidence. A crashed runner never crashes the audit.
- Mutants outside the changed files are ignored: Rule 5 audits the task diff.
- A changed file with no mutant is a spot-check gap unless a manual attestation
  covers it.
- A manual `SpotCheckAttestation` (`by`, ISO `at`, covered `files`, positive
  `checked`) is the fallback when no runner is supplied. It cannot erase a
  concrete surviving mutant: automated evidence outranks an attestation.

### Temp-copy runner — the real tree is never mutated

`createTempCopyMutationRunner({ root, run, tempDir? })` is the safe production
implementation. It:

1. reads the original file (read-only);
2. requires the `find` fragment to occur **exactly once** — ambiguity is
   `invalid` and nothing is written;
3. creates a `mkdtemp` directory (under `tempDir`, default `os.tmpdir()`);
4. writes the mutated file at the same relative path inside that directory;
5. calls the injected `run({ mutation, originalPath, tempPath, testCommand })`
   executor;
6. removes the temporary directory in a `finally` block.

The executor receives the temp path and must run the mapped test against that
copy (a sandbox, overlay, or test harness that honors `tempPath`). The helper
guarantees the mutation never leaks into the repository: the original path is
only read. Exit code 0 from the executor means the mutant survived; non-zero
means killed. A failed cleanup or executor crash is surfaced as `invalid`.

The runner is injectable at two levels: `checkMutationSpotCheck` takes any
`MutationRunner`, and `createTempCopyMutationRunner` takes the test executor.
Tests use a fake runner, so the suite never runs a full test suite.

## Scope creep — `renar/scope-creep`

`checkScopeCreep({ changedFiles, scope, taskId })` matches every changed file
against the task's `include` globs (minus `exclude`). An unmatched file is an
`error` finding with the file path, the scope patterns and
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
- `createFileHistoryStore(path)` for an explicit path;
- `createDefaultMetricsHistory(root?)` for the default
  `<root>/.nocowboy/audit/metrics.json` (root defaults to `process.cwd()`);
- `defaultMetricsHistoryPath(root?)` exposes the same path.

The store path is injectable: `createFileHistoryStore` takes any path and
`createDefaultMetricsHistory` takes any root. The file format is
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

`test/nocowboy/audit/metrics/renar.test.ts` proves Rule 4's convention and
override markers, Rule 5 killed/survived/gap/attestation behaviour, the
temp-copy runner (original untouched, temp removed, operator/boolean/literal
swaps, ambiguity, crash), and scope creep.
`test/nocowboy/audit/metrics/metrics.test.ts` proves the formulas, baseline
window, trend direction, persistence round-trip, the default `.nocowboy/` path,
duplicate rejection, and the text/SARIF report integration.
