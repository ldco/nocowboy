# Baseline budget: owner, reason, expiry and an enforced shrink target

The audit baseline is a list of accepted legacy defects. The ratchet in
`audit-baseline-trunk-authority` guarantees the list never grows silently, but
it does not make the list smaller. A baseline of ~1,658 graph entries plus
~1,807 workflow entries can therefore survive for releases while every run says
"no new findings". This feature makes the baseline an explicit, owned and
expiring debt with a release target.

## What changed

| Concern | Mechanism |
| --- | --- |
| Who owns an accepted entry | `scripts/audit-baseline-notes.json` → `ids` / `rules` / `paths` / `defaults` |
| Why it is accepted | the same notes store; an entry that resolves no `reason` is rejected |
| When it must be re-reviewed | `expires` (ISO date); expired entries are listed by the shrink report |
| Growth gate | `audit baseline --update` requires `--reason`; otherwise exit 1, nothing written |
| Growth audit trail | every update appends `{at, kind, reason, owner, added}` to `updates` |
| Shrink visibility | `audit full` prints a shrink report: fixed ids, top rules, top packages, ages, expiry |
| Release pressure | `audit baseline --release-check` compares entry counts with the release budget; `--enforce` (release branch/PR and publish) makes an over-target budget block |

The baseline files themselves stay generated and schema-stable. The annotations
and the budget live in a reviewed side-car.

## Why a notes store instead of fields on every entry

The baseline holds thousands of generated entries. Adding `owner`, `reason` and
`expires` to every entry would:

- make every regeneration produce a multi-megabyte diff unrelated to the scan;
- put reviewed human decisions into a file the scanner rewrites;
- invite hand-editing a generated file, which is exactly how the 1.23.0
  baseline was corrupted.

The side-car resolves the same information deterministically with four layers:

```
id (af_…)  >  ruleId  >  path prefix (longest first)  >  defaults
```

Fields are merged independently. A rule can override `reason` and inherit
`owner`/`expires` from `defaults`; a directory prefix can own a package without
repeating the owner for every rule in it. That is how the existing ~3,465
entries are annotated without a line-per-entry migration: the reviewed store
ships per-rule notes plus `defaults`, and they all resolve.

The validation is real, not documentary: `assertAnnotatedBaseline` resolves
every entry at load and at update, and fails with the exact id, rule and path
when an entry resolves no owner, reason or expiry. An empty baseline needs no
notes (there is nothing to explain); a non-empty baseline with no store is
rejected.

### `introduced` (age)

Legacy entries have no historical timestamp in the baseline schema. The notes
store records `introduced` at the rule/default layer for the 1.24.0 migration
and writes an exact `introduced` date for every id accepted by
`--update --reason`. The shrink report prints the age from that field and
`unknown` when no field exists. The migration date is a deliberate, documented
approximation, not a fabricated first-seen date.

## Growth requires a reason

```
nocowboy audit baseline --graph --update --reason "new MCP adapter headers"
```

- Without `--reason` (or with a blank one) the command exits 1 before scanning
  and writes nothing.
- With `--reason`, the union merge is unchanged: new ids are added, entries for
  files a partial checkout cannot see are preserved.
- Each added id gets an explicit `ids` note: `owner` from `--owner` or
  `defaults.owner`, `reason` from `--reason`, `expires` from `--expires` or
  `defaults.expires`, `introduced` from today.
- The update appends an audit record to `updates`. The notes are validated
  before the baseline is written, so an update that cannot be annotated leaves
  both files untouched.
- `--update` is available for `--graph`, `--workflow` and `--boundary` through
  the same command and the same notes path.

`audit full --update-baseline` uses the same gate: `--reason` is mandatory and
the accepted ids are recorded in the same notes store.

## Shrink report

`audit full` appends a shrink report to its text output (and `shrink` in
`--json`). It is built from the same comparison the ratchet used, so the ids it
lists are exactly the ids the ratchet called fixed:

```
shrink report [workflow]: 1791 entries, 16 fixed
  fixed:
    af_… graph/dead-exports packages/… (age 37d)
  top rules:
    graph/dead-exports 1039 — fix: remove the export or wire it into a real consumer (owner opencode-maintainers)
    graph/unreachable-symbols 409 — fix: delete the symbol or register the dynamic entry point
  top areas:
    packages/opencode 820
    packages/app 310
  age: median 37d, oldest 92d (af_…), 0 unknown
  expired: 12 accepted entries past expiry
  budget 1.24.0: 1791 / 1627 (start 1807, -10%) over by 164
```

The report answers the four questions the ratchet cannot: what was fixed, which
rules/packages dominate the debt, how old the debt is, and which accepted
entries have passed their expiry. It is read-only and cheap (no extra scan).

## Release budget

`scripts/audit-baseline-notes.json` carries the budget:

```json
"budget": {
  "release": "1.24.0",
  "detectors": {
    "graph":    { "start": 1658, "shrink": 0.1 },
    "workflow": { "start": 1807, "shrink": 0.1 },
    "boundary": { "start": 4, "shrink": 0 }
  }
}
```

`start` is the detector's entry count at the start of the release window;
`shrink` is the fraction it must lose by release. The target is
`ceil(start * (1 - shrink))` — `1493` for graph and `1627` for workflow at
`-10%`.

```
bun run audit:budget
# equivalent to: nocowboy audit baseline --release-check
```

`packaging/publish.sh` reads the version first and immediately runs
`audit:budget:enforce -- --release-version "$VERSION"` under
`set -euo pipefail`, so a local release aborts before the build when a detector
is over target; CI runs the same enforced form on a `release/*` branch or a PR
into one (`.github/workflows/audit-merge-gate.yml`). The gate is
**version-scoped and explicitly enforced**: it reads the version being released
(`packages/opencode/package.json`, or an explicit `--release-version`) and an
over-target detector blocks only when **both** conditions hold:

- `--enforce` is passed — a plain `--release-check` / `audit:budget` run only
  informs (it prints the table and exits 0 even at or after the gate);
- that version is at or after `budget.release`.

A hotfix on an earlier line (publishing `1.22.1` while the budget targets
`1.25.0`) therefore prints the budget for visibility and passes with exit 0,
even if `--enforce` is passed, so a later release's shrink target can never
block a hotfix. The exact rule and CI wiring are in
`docs/features/audit-release-budget-scope.md`. The check does **not** scan: it
measures the committed baselines and validates their annotations, so it is
cheap enough for the release pipeline and cannot be confused by a partial
checkout. Because it only reads, it may run in a branch worktree; building a
baseline still requires the trunk. It exits 1 when a selected detector is over
its target and names the excess. It is deliberately opt-in relative to
`--check`: the normal development gate blocks new findings, while the release
gate enforces the shrink target. Until the shrink work lands the `1.24.0`
release check fails by design — that is the forcing function this feature
exists to provide, scoped to the release it protects.

## Reduction plan (top rules and packages)

The shrink report names the largest rules and package areas with a concrete
action per rule (`fix`, allowlist with an owner/reason/expiry, or remove the
rule). The canonical mapping lives in
`packages/opencode/src/nocowboy/audit/shrink-report.ts` (`RULE_ACTIONS`):

| Rule | Next action |
| --- | --- |
| `graph/dead-exports` | remove the export or wire it into a real consumer |
| `graph/unreachable-symbols` | delete the symbol or register the dynamic entry point |
| `graph/import-cycles` | split the lowest edge of the cycle |
| `graph/layer-violations` | move the module or invert the dependency |
| `language/typescript/ts-suppress-type-checking` | remove the suppression or narrow the type |
| `language/typescript/ts-hardcoded-secret` | move the fixture literal to an allowlisted path |
| `language/typescript/ts-unsafe-html-sink` | use the sanitizer API or prove the sink is trusted |
| `language/typescript/ts-dynamic-eval` | replace eval with an explicit dispatcher |
| `boundary/unvalidated-input` | validate at the trust boundary |

Expired entries are listed separately because an expiry that nobody revisits is
not a control. Re-reviewing an expired entry means either fixing it, extending
its expiry with a new reason, or pruning it.

## Code map

- `packages/opencode/src/nocowboy/audit/baseline-notes.ts` — notes schema,
  precedence, validation, update recording, release budget.
- `packages/opencode/src/nocowboy/audit/shrink-report.ts` — shrink report and
  reduction plan.
- `packages/opencode/src/nocowboy/audit/baseline-command.ts` — `--reason`,
  annotation validation, `--release-check`, `--enforce`, update audit trail.
- `packages/opencode/src/nocowboy/audit/workflow.ts` — `--update-baseline
  --reason`, shrink report on full runs.
- `packages/opencode/src/cli/cmd/audit.ts` — CLI flags (`--reason`, `--owner`,
  `--expires`, `--release-check`, `--enforce`, `--release-version`).
- `scripts/audit-ci.ts` — `--release-budget [--enforce]` CI entry point for the
  release-branch/PR gate.
- `scripts/audit-baseline-notes.json` — reviewed annotations and budget.
- `packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts` —
  temp-baseline tests for every acceptance criterion.

## Acceptance criteria → evidence

| AC | Test |
| --- | --- |
| An entry without owner/reason is rejected | `baseline-budget.test.ts` → “rejects an entry that resolves to no owner/reason/expiry” and “rejects an existing baseline entry with no annotation before scanning” |
| `--update --reason` accepts growth; without a reason exit 1 | “accepts growth with --reason for graph, workflow and boundary through one path”; “refuses growth without --reason and writes nothing”; “refuses growth it cannot attribute to an owner”; “refuses growth it cannot annotate with an expiry” |
| Shrink report lists fixed ids, top rules and ages | “lists fixed ids, top rules and record ages from the notes store”; `workflow.test.ts` → “a full run prints a shrink report with the fixed id and its age” |
| Release budget fails when exceeded | “computes the target and flags a detector over it”; “--release-check --enforce fails when a tracked baseline is over target and never scans”; “the target release is blocked while over target only when --enforce is passed” |
| An unenforced check only informs | “an over-target budget at the target version only informs without --enforce” |
| An earlier version is not blocked by the target budget | “an earlier version is not blocked by an over-target baseline”; “an earlier hotfix line stays informational even when --enforce is passed” |
| Everything is tested on a temp baseline | every test creates `mkdtempSync` roots; no test opens the tracked baselines |

## Residual risks

- The legacy `introduced` dates are the migration date, not true first-seen
  dates; the report labels unknown ages and records exact dates for new growth.
- `expires` is reported but does not fail the normal `--check`; expiring an
  accepted defect is a review signal, not a merge blocker. The enforced release
  check (`--release-check --enforce`) is the place where the budget (and
  therefore the overall size) blocks; the plain check only informs.
- The budget starts at the current counts, so `--release-check` fails until the
  first shrink lands. This is intentional and visible in CI; lowering `start`
  without actually shrinking the baseline would be a lie caught by review.
