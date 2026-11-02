# Documentation sync with code (version guard)

> Roadmap id: `docs-sync-with-code` — status tracked in `docs/roadmap.json`.

## Description

Documentation lagged the code. The roadmap item listed four known drifts; each
was re-checked against the tree before editing (the list itself was partly stale —
two files had already been touched, the real version had moved to 1.8.8, and the
guard was the only piece still missing).

- **`docs/known-issues.md`** — states the real version, `1.8.8`, read from
  `packages/opencode/package.json` (not from memory), and now lists all four
  structural blockers plus the RC/release-gate chain as separate groups instead
  of four entries that hid the other ten `blocked` items.
- **`docs/reference/competitive-analysis.md`** — dated-snapshot banner; the
  claims the code has since disproved are marked `superseded` inline: Docker
  sandbox (`nocowboy/sandbox.ts`), web/PWA client (`packages/app`), enforced loop
  closure (autopilot + roadmap double audit), handoff, coherence check,
  DONE_WITH_CONCERNS and branch-per-task worktrees. Claims still true on
  2026-11-02 (no Windows build, no IDE integration, ecosystem size) are left as
  history and labelled as such.
- **`docs/analysis/harness-comparison.md`** — dated snapshot; the "no durable
  resumable workflow engine" gap and the "long-horizon orchestration" bottom
  line are corrected to the implemented goal loop / autopilot / resumable
  roadmap runner.
- **`docs/plans/autonomous-agent-loop.md`** — status is **Implemented** with
  real code pointers (`session/goal.ts`, `session/autopilot.ts`,
  `session/stop-hooks.ts`, `agent-teams/`, `permission/auto-classifier.ts`,
  `roadmap/audit.ts`, `cli/cmd/run.ts`), and the former "missing" table is now a
  "was missing → where it lives" table with the real file names instead of the
  ones the original proposal guessed.
- **`docs/plans/*`** — `code-cleanup-map.md` and `deepseek-cost-20x-fix.md` are
  labelled dated snapshots so their measured numbers are not quoted as current.
- **Process fix** — `scripts/lib/version-sync.ts` extracts the version claimed
  by `docs/known-issues.md` and compares it with
  `packages/opencode/package.json`. `docs:check`
  (`scripts/generate-docs.ts --check`) fails on a missing claim or a mismatch and
  passes on a match. Tests prove both directions with throwaway trees, plus a
  test that the repository itself is in sync.

## Key files

- `docs/known-issues.md`
- `docs/reference/competitive-analysis.md`
- `docs/analysis/harness-comparison.md`
- `docs/plans/autonomous-agent-loop.md`, `docs/plans/code-cleanup-map.md`,
  `docs/plans/deepseek-cost-20x-fix.md`
- `scripts/lib/version-sync.ts` — `extractClaimedVersion`, `checkKnownIssuesVersion`
- `scripts/generate-docs.ts` — the guard runs in `--check`
- `packages/opencode/test/nocowboy/docs-version-sync.test.ts`

## Verification

- `bun run typecheck` — clean.
- `bun run docs:check` — generated docs in sync **and** known-issues version
  matches the package.
- `bun test test/nocowboy/docs-version-sync.test.ts` — 8 passed, 0 failed;
  covers drift → error, match → no error, missing line → error, missing file →
  error, and the live repository state.
- Drift demo: `docs:check` exits 1 when the claimed version is temporarily
  changed and 0 after restoring it (see the task report).
- `docs/roadmap.json` and generated `ROADMAP.md`/`CHANGELOG.md` were not edited;
  the worktree commit contains only docs, the script guard and its test.

## Residual risk

`docs:check` runs in pre-push and in CI, not in pre-commit — a release commit
that bumps `packages/opencode/package.json` without updating `known-issues.md`
is caught at push time, not at commit time. That is intentional: the release
path owns the package version, and the guard's job is to refuse to ship the
mismatch. The guard only checks the version *claim* in `known-issues.md`; it does
not attempt to validate prose in the dated analyses (they are snapshots by
design).
