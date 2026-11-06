# Audit finding model and rule registry

> Part of the audit contract for v1.23.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/`.

## Description

Before this contract every check produced its own result shape: the quality
ratchet printed counters, TypeScript checks returned a `Map` of diagnostics,
the roadmap audit returned a verdict, reviews returned free text. Findings
could not be combined, deduplicated across runs, prioritized, or fed back into
the roadmap.

This feature introduces one language-independent `AuditFinding`, a versioned
rule registry keyed by `(language, ruleId)`, a SARIF 2.1.0 report, and the
`nocowboy audit` CLI. Every future detector — graph, contracts, semantics —
writes the same contract instead of inventing another output format.

## Finding contract

`AuditFinding` has exactly these fields:

| Field | Type | Meaning |
|---|---|---|
| `id` | `string` | Stable hash, `af_` + 32 hex chars |
| `language` | `string` | Language of the audited file, or `"unknown"` |
| `ruleId` | `string` | Rule id from the `(language, ruleId)` registry |
| `ruleVersion` | `string` | Semver of the rule that produced the finding |
| `severity` | `info \| warning \| error \| critical` | Impact |
| `confidence` | `confirmed \| hypothesis` | Proven vs inferred; a hypothesis needs evidence |
| `detector` | `deterministic \| semantic \| hybrid` | How the finding was produced |
| `path` | `string` | Repository-relative path |
| `line` | `number` | 1-based line, always `>= 1` |
| `evidence` | `string[]` | Proof; merged on dedup, never duplicated |
| `repro` | `string` | Command or steps that reproduce the finding |
| `message` | `string` | Human-readable defect statement |

The JSON Schema is exported as `FINDING_JSON_SCHEMA` (draft-07) and the runtime
guard `isAuditFinding` enforces the same shape at trust boundaries (CLI input
files, cached results). A finding without evidence, rule id, path or message is
rejected at construction (`createFinding`).

### Stable id

```
id = "af_" + sha256(JSON.stringify([language, ruleId, path, symbol]))[0..32]
```

`symbol` is supplied by the detector (function, class, rule target) and is not
persisted as a field; it participates only in identity. Line and evidence are
excluded from the hash, so moving a finding down a file or enriching its
evidence does not create a second identity. JSON encoding of the tuple prevents
separator collisions between components. Path separators are normalized. The
language is part of the hash, so identical rule/path/symbol in two languages
produce different ids.

### Dedup

`dedupeFindings` groups by stable id, i.e. by
`(language, ruleId, path, symbol)`. One rule on one symbol yields exactly one
finding. Merging takes the strongest severity, `confirmed` over `hypothesis`,
the earliest line, the first non-empty repro, and the union of evidence in
first-seen order. Different symbols or different rules stay separate.

## Registry contract

`AuditRuleRegistry` stores rules keyed by `(language, ruleId)`.

| Field | Type | Validation |
|---|---|---|
| `language` | `string` | lowercased canonical language id |
| `id` | `string` | non-empty, unique within the language |
| `version` | `string` | semver (`semver.valid`) |
| `scope` | `string` | non-empty; what the rule inspects |
| `detector` | `deterministic \| semantic \| hybrid` | enum |
| `autofixable` | `boolean` | required |

Registering the same `(language, id)` twice throws
`DuplicateAuditRuleError`; an invalid semver, empty id/scope or invalid
detector throws `InvalidAuditRuleError`. `rules()` returns a sorted copy, so
the catalog output is stable.

`CORE_RULES` / `coreRegistry()` hold the rules that exist today (the two
quality-ratchet checks); the catalog is the single source of truth for
`nocowboy audit rules`.

### Unknown language coverage

An unregistered language is never dropped. `applyLanguageCoverage`:

- rewrites `language` to `"unknown"` for every finding whose language has no
  registered rule;
- records the original label in `coverage.unknownLanguages` and in a
  `language: "unknown"` coverage entry with the per-bucket finding count;
- leaves the stable id untouched, because it was computed from the original
  language — collapsing labels to `"unknown"` cannot merge distinct findings.

## Report

`toSarif(findings)` emits SARIF 2.1.0 (`version`, `$schema`,
`runs[].tool.driver.rules`, `runs[].results`). SARIF rule ids are
language-qualified (`typescript/quality-ratchet/as-any`) because the registry
keys by `(language, ruleId)`; the raw rule id remains in `properties.ruleId`.
Severity maps to SARIF level (`critical`/`error` → `error`, `warning` →
`warning`, `info` → `note`); confidence, detector, evidence and repro travel in
the result property bag. `renderText` prints severity, confidence, rule,
message, evidence and repro for every finding, plus the unknown-language
coverage warning.

## CLI

Registered through the real lazy registry (`src/cli/registry.ts`) and the
command barrel (`src/nocowboy/commands.ts`):

```text
nocowboy audit rules [--json]              # versioned rule catalog
nocowboy audit report [--json] [--input f] # SARIF JSON or text report
```

`--input` accepts a JSON array or `{ "findings": [...] }`; `-` reads stdin.
Malformed input exits 1 with a diagnostic and produces no partial report.

## Tests

All acceptance criteria are proven in `packages/opencode/test/nocowboy/audit/`:

| AC | Test |
|---|---|
| JSON schema validates a sample | `finding.test.ts` — "validates a real finding", "rejects …" |
| SARIF 2.1.0 validator passes (critical) | `report.test.ts` — "emits a valid SARIF 2.1.0 log"; `cli.test.ts` — "`--json` prints valid SARIF" |
| `language` on every finding; `(language, ruleId)` keying; unknown preserved | `finding.test.ts` — "every finding carries language"; `registry.test.ts` — "keys rules by", "unknown language is preserved" |
| Stable id reproducible; different symbols differ | `finding.test.ts` — "is reproducible", "differs for different symbols", "different languages cannot collide" |
| Duplicate `(language, id)` and invalid semver rejected | `registry.test.ts` — "rejects a duplicate", "rejects an invalid semver" |
| Dedup merges evidence | `finding.test.ts` — "collapses one rule on one symbol" |
| `audit rules` prints catalog; `audit report --json` valid JSON | `cli.test.ts` — "prints the versioned rule catalog", "`--json` prints valid SARIF" |

Support: `schema-validator.ts` (draft-07 subset used by the schema test),
`sarif-validator.ts` (SARIF 2.1.0 structural validator), `fixtures.ts`.

## Non-goals

This ticket defines the contract, registry, report and CLI. It does not add new
detectors; findings reach `audit report` through `--input` until the detectors
land in later tickets.
