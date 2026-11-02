# Documentation sync with code (version guard)

**Status:** done
**Version:** v1.9.0
**Roadmap id:** docs-sync-with-code

## Goal
Bring the analytical docs back in line with the code, and make the failure mode
(the version claimed in `docs/known-issues.md` drifting from
`packages/opencode/package.json`) mechanically impossible to ship.

## Acceptance Criteria
- [x] `docs/known-issues.md` states the real version from `packages/opencode/package.json`
      and lists the actual open blockers from `docs/roadmap.json`.
- [x] Dated analyses (`docs/reference/competitive-analysis.md`,
      `docs/analysis/harness-comparison.md`, `docs/plans/*.md`) are visibly
      snapshots and no longer assert superseded gaps as current.
- [x] `docs/plans/autonomous-agent-loop.md` says Implemented and points at real files.
- [x] `docs:check` fails on version drift and passes on a match; both directions
      are covered by tests.
- [x] `bun run typecheck` clean, `bun run docs:check` passes, targeted tests green.
- [x] `docs/roadmap.json`, generated `ROADMAP.md`/`CHANGELOG.md` untouched.

## Files
- `docs/known-issues.md`
- `docs/reference/competitive-analysis.md`
- `docs/analysis/harness-comparison.md`
- `docs/plans/autonomous-agent-loop.md`
- `docs/plans/code-cleanup-map.md`
- `docs/plans/deepseek-cost-20x-fix.md`
- `scripts/lib/version-sync.ts`
- `scripts/generate-docs.ts`
- `packages/opencode/test/nocowboy/docs-version-sync.test.ts`
- `docs/features/docs-sync-with-code.md`

## Tests
- `bun test test/nocowboy/docs-version-sync.test.ts` — 8 pass, 0 fail.
- `bun run typecheck`
- `bun run docs:check`
