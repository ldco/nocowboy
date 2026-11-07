# Release budget scope: explicit enforcement on the release line

The audit budget (`scripts/audit-baseline-notes.json` → `budget`) shrinks each
tracked baseline by a fraction per release. The target is aspirational during
the line and blocking at the release. Version scoping protected older hotfix
lines, but by itself it let a red baseline ride the whole line and surface only
when the release version was bumped. This feature makes enforcement explicit
(`--enforce`) and keeps the hotfix protection: a release branch/PR enforces the
budget early, every other line only informs.

## The rule

Two independent conditions must both hold for an over-target detector to fail
the command:

1. **Enforcement is explicit** — `--enforce` is passed. A plain
   `--release-check` (and therefore `bun run audit:budget`) is informational:
   it prints the budget table and exits 0 even when a detector is over target
   and even at or after `budget.release`.
2. **The version is in scope** — the version being released
   (`--release-version`, else `packages/opencode/package.json`) is at or after
   `budget.release`. Before the gate the command informs even when `--enforce`
   is passed, so a later release's target can never block a hotfix.

| Invocation | Version vs `budget.release` | Over target | Exit | Output |
| --- | --- | --- | --- | --- |
| `--release-check` | any | any | `0` | table + informational note |
| `--release-check --enforce` | before the gate (`1.22.x`, `1.23.x`) | yes | `0` | table + “not enforced even with `--enforce`” |
| `--release-check --enforce` | at/after the gate (`1.25.0`) | no | `0` | table, `release budget: OK` |
| `--release-check --enforce` | at/after the gate (`1.25.0`) | yes | `1` | table + `FAIL over by N` |

Configuration failures always exit `1`, because the check could not verify
anything — they are not “over budget” outcomes:

- no `budget` in the notes store;
- an unparseable version, a missing version, or an invalid `budget.release`;
- a baseline entry that resolves no owner/reason/expiry;
- `--enforce` without `--release-check`.

`--release-check` never scans. It measures the committed baselines, so it is
cheap enough for every PR and cannot be confused by a partial checkout.

## Where enforcement runs

- **Release branch / PR to the target** — `.github/workflows/audit-merge-gate.yml`
  job `audit-release-budget` runs the portable CI entry point
  `bun scripts/audit-ci.ts --release-budget --enforce` for pushes to
  `release/**`, for PRs whose base **or** head is a `release/**` branch, and
  for a manual dispatch. The script calls the same `runBaselineCommand` check as
  the CLI (one owner, no drift) and maps a configuration error to exit 2, so an
  unverifiable budget never reads as a pass. The job derives the target version
  from the branch name (`release/1.25.0` → `1.25.0`) so the check runs against
  the version the branch releases, not a `package.json` bumped later; with no
  branch/input version it falls back to `budget.release`.
- **Local release** — `packaging/publish.sh` reads the version, then immediately
  runs `audit:budget:enforce -- --release-version "$VERSION"` under
  `set -euo pipefail`, so `bun run release` aborts before any build when a
  detector is over target for the version being published. The version is
  passed explicitly: the script no longer relies on the informational
  `audit:budget` or on a `package.json` fallback that cannot prove enforcement.
- **Hotfix lines and everyday CI** — no `--enforce`. `bun run audit:budget`
  stays informational: a `1.22.x`/`1.23.x` hotfix sees the table and passes.
- **Manual release check** — `bun run audit:budget -- --release-version 1.25.0`
  informs; add `--enforce` to gate.

```bash
# informational (hotfix line, local visibility)
bun run audit:budget -- --release-version 1.22.1

# enforced (release branch/PR to the target, manual dispatch, `bun run release`)
bun run audit:budget:enforce -- --release-version 1.25.0
# equivalent to:
nocowboy audit baseline --release-check --enforce --release-version 1.25.0

# the CI entry point used by the release-budget job (exit 0/1/2)
bun scripts/audit-ci.ts --release-budget --enforce --release-version 1.25.0
```

`--release-check` and `--enforce` also appear in `nocowboy audit baseline
--help`. The JSON form (`--json`) reports `versionApplies`, `enforce`,
`enforced` (the effective block) and `exitCode` separately, so a consumer can
tell a version-scoped pass from an enforced pass.

## Code map

- `packages/opencode/src/nocowboy/audit/baseline-command.ts` —
  `runReleaseCheck`: version gate, `--enforce`, exit contract, informational
  messages.
- `packages/opencode/src/cli/cmd/audit.ts` — `--release-check`, `--enforce`,
  `--release-version` flags and their validation.
- `package.json` — `audit:budget` (informational) and `audit:budget:enforce`
  (blocking).
- `packaging/publish.sh` — reads the release version and runs the enforced
  check before the typecheck and build (`set -euo pipefail` aborts publication).
- `scripts/audit-ci.ts` — `--release-budget [--enforce] [--release-version <v>]`
  mode: the portable CI entry point, with exit 0 (within/informational),
  1 (over target when enforced), 2 (configuration error / cannot run).
- `.github/workflows/audit-merge-gate.yml` — `audit-release-budget` job for
  `release/**` branches and PRs, plus manual dispatch.
- `packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts` —
  temp-baseline tests for both behaviours.
- `packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts` — spawns
  `scripts/audit-ci.ts --release-budget` and asserts the three outcomes.

## Acceptance criteria → evidence

| AC | Test |
| --- | --- |
| Hotfix version stays informational (1.22.x/1.23.x) | “an earlier version is not blocked by an over-target baseline”; “an earlier hotfix line stays informational even when --enforce is passed” |
| A release over target fails when enforced | “--release-check --enforce fails when a tracked baseline is over target and never scans”; “the target release is blocked while over target only when --enforce is passed” |
| Unenforced target-version check only informs | “an over-target budget at the target version only informs without --enforce” |
| Both behaviours tested; rule documented | this document + the release-budget section of `docs/features/audit-baseline-budget-shrink.md` |
| `--enforce` is not usable as an accidental gate | “--enforce without --release-check is refused”; “--json separates the version gate from the effective enforcement”; “--enforce outside release-budget mode is refused” |
| The CI entry point enforces the same rule | “release budget informs at the target version without --enforce”; “release budget blocks an over-target detector when enforced”; “release budget stays informational on a hotfix line even when enforced” |

## Residual risks

- CI derives the target version from `release/<version>` branch naming. A
  release cut under another name must use the manual dispatch input
  `release_version`; otherwise the check falls back to `package.json` and the
  version gate applies as written.
- Enforcement is only as honest as `budget.start`: lowering it without actually
  shrinking the baseline still passes the arithmetic and is caught by review,
  not by this gate.
- The budget is measured on the committed baselines, not on a fresh scan, by
  design; a stale baseline that under-reports the tree is a baseline problem,
  not a budget problem.
- The earlier accepted shrink item's verify directive,
  `bun run audit:budget -- --release-version 1.25.0`, is informational now (no
  `--enforce`), so it can no longer prove the budget. The enforced proof going
  forward is `bun run audit:budget:enforce -- --release-version 1.25.0` (or the
  CI entry point). `docs/roadmap-finished.json` is human-owned and was not
  edited; this note is the record for the next release review.
- The audit merge gate has no shell rule pack, so a `packaging/publish.sh`
  change is reported as “no audit rule covers this file's language” (exit 2)
  and cannot pass the diff gate; the enforcement fix there is reviewed by
  tests and by the documented local-release proof, and needs a shell pack in a
  separate item before the gate can examine it.
