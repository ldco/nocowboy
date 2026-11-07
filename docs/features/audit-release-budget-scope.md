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
  job `audit-release-budget` runs `bun run audit:budget:enforce` for pushes to
  `release/**`, for PRs whose base **or** head is a `release/**` branch, and
  for a manual dispatch. The job derives the target version from the branch
  name (`release/1.25.0` → `1.25.0`) so the check runs against the version the
  branch releases, not a `package.json` bumped later.
- **Release command** — `bun run release` runs `audit:budget:enforce` before
  `packaging/publish.sh`, so a local release cannot ship over target. The
  budget step inside `packaging/publish.sh` itself remains the informational
  `audit:budget` report.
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
- `package.json` `release` — runs the enforced check before `packaging/publish.sh`.
- `.github/workflows/audit-merge-gate.yml` — `audit-release-budget` job for
  `release/**` branches and PRs, plus manual dispatch.
- `packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts` —
  temp-baseline tests for both behaviours.

## Acceptance criteria → evidence

| AC | Test |
| --- | --- |
| Hotfix version stays informational (1.22.x/1.23.x) | “an earlier version is not blocked by an over-target baseline”; “an earlier hotfix line stays informational even when --enforce is passed” |
| A release over target fails when enforced | “--release-check --enforce fails when a tracked baseline is over target and never scans”; “the target release is blocked while over target only when --enforce is passed” |
| Unenforced target-version check only informs | “an over-target budget at the target version only informs without --enforce” |
| Both behaviours tested; rule documented | this document + the release-budget section of `docs/features/audit-baseline-budget-shrink.md` |
| `--enforce` is not usable as an accidental gate | “--enforce without --release-check is refused”; “--json separates the version gate from the effective enforcement” |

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
