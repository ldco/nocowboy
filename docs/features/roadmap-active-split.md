# Roadmap split: active plan + implemented archive, scoped verification

Status: implemented 2026-11-04 (v1.17.0)

## Problem

`docs/roadmap.json` used to keep both the active plan and every completed
feature, and the verifier merged them for every run. That meant an ordinary
pre-commit audit spawned a serial `bun test` for **all 250+ done features**:
10+ minutes per commit and enough disk I/O to trigger a storage-controller
timeout on 2026-11-04 (the repo NVMe went read-only).

Two different jobs were conflated:

1. "does this commit break anything I am working on?" — a targeted, cheap check;
2. "is the entire shipped history still green?" — an explicit, expensive check.

## Design

Two files, one source of truth per lifecycle stage:

- `docs/roadmap.json` — the active plan: `planned`, `in_progress`, `in_review`,
  `blocked`.
- `docs/roadmap_implemented.json` — terminal features: `done`, `abandoned`.

Archiving is a storage split, not a deletion: readers merge both files, so
CHANGELOG.md and the full audit still see history. The pre-1.17 name
`docs/roadmap-finished.json` is read for compatibility and migrated (merged,
then removed) by the archiver.

## Verification scopes

| command | scope | cost |
|---|---|---|
| `nocowboy roadmap verify` | active plan only (`roadmap.json`) | small |
| `nocowboy roadmap verify --changed=a,b` | level-A: only directives intersecting the changed paths, active + implemented | tiny |
| `nocowboy roadmap verify --all` | level-B: every completed feature, active + implemented | full |

`bun run verify` and `bun run verify:all` are the root-level equivalents.
`.husky/pre-commit` uses `--changed` with the staged paths; it skips the audit
entirely when nothing staged intersects a directive. Audit #2 and `roadmap
audit` use `--all`, because they gate `done` for the whole merged roadmap.

## Finish roadmap establishes the layout

Starting a roadmap run (`/roadmap` from the palette or the flag button) calls
`archiveTerminalFeatures(root, { create: true })` **before** the conductor reads
the plan:

- `docs/roadmap_implemented.json` is created if it does not exist;
- only terminal features (`done`, `abandoned`) move out of `docs/roadmap.json`;
  `planned` / `in_progress` / `in_review` / `blocked` stay;
- the command then reads the archived plan, so a roadmap with nothing left
  answers "Roadmap complete: archived N finished feature(s)" instead of arming
  a run with no work.

The toolbar's finish button stays available for a done-only legacy roadmap
(`hasUnfinishedRoadmap || hasTerminalFeatures`), which is the transition that
creates the file. Worktree finish keeps the no-create behaviour: an item that
only reaches `in_review` must not sprout an empty archive.

## Files

- `scripts/lib/roadmap-types.ts` — `IMPLEMENTED_ROADMAP_FILE`, legacy fallback,
  `loadRoadmapPair`, `selectVerification`.
- `scripts/verify-roadmap.ts` — default/`--changed`/`--all` scope, explicit
  scope banner, validation of the merged file.
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — writes
  `roadmap_implemented.json`, merges and removes the legacy archive.
- `packages/opencode/src/cli/cmd/roadmap.ts` — `verify --all` / `--changed`
  flags; archive output names.
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — audit #2 defaults to
  `--all`.
- `.husky/pre-commit` — targeted level-A audit, no full history.

## Acceptance criteria

- Default verification never runs directives of implemented features.
- `--all` verifies the active plan and the implemented archive.
- `--changed` verifies only intersecting directives, across both files.
- Archiving writes `roadmap_implemented.json`; a legacy
  `roadmap-finished.json` is migrated without losing features or versions.
- Starting a roadmap run creates `roadmap_implemented.json` when missing and
  moves only terminal features for it.
- `roadmap_audit` (audit #2) still verifies the whole merged roadmap.

## Verification

- `packages/opencode/test/nocowboy/roadmap-split.test.ts`
- `packages/opencode/test/nocowboy/archive.test.ts` (create-on-demand)
- `packages/opencode/test/nocowboy/goal-command.test.ts` (archived answer)
- `packages/opencode/test/nocowboy/workspace-actions.test.ts` (button predicate)
- `bun run typecheck`
- `bun run scripts/verify-roadmap.ts --changed=...` for this feature
