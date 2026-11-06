# Version consistency gate

> Roadmap id: `version-consistency-gate` — status tracked in `docs/roadmap.json`.

## Description

Release 1.20.5 shipped from a tree whose TUI features were already closed as
1.21.0: `packages/opencode/package.json` said 1.20.5, while
`docs/backlog/finished/1.21.0/`, `docs/roadmap.json` and `docs/CHANGELOG.md`
said 1.21.0. A human found the drift; no gate did.

`scripts/version-check.ts` is the machine guard. It reads four sources:

| Source | How the version is selected |
|---|---|
| `packages/opencode/package.json` | its `version` field; this is the reference |
| `docs/backlog/finished/` | the newest **semver** directory name |
| `docs/roadmap.json` | the last entry in `versions` with a non-empty `description` |
| `docs/CHANGELOG.md` | the highest-semver `## vX.Y.Z` section |

Every non-package source must equal the package version. Any mismatch prints a
machine-readable line and exits 1:

```
FAIL version 1.20.5 != 1.21.0 (docs/backlog/finished/)
```

Missing required sources (package, roadmap, CHANGELOG) also fail. A missing or
empty `docs/backlog/finished/` is valid — the first release has no finished
folders — and contributes no version instead of failing.

Patch releases are allowed: the gate asks only that all sources name the same
current version, not that the version is a minor bump.

## Why the newest CHANGELOG section, not the first heading

`docs/CHANGELOG.md` is generated oldest→newest from `docs/roadmap.json`, so the
first `## vX.Y.Z` heading is the oldest release (currently `v0.6.1`). Taking the
literal first heading would fail every current tree and would contradict the
gate's own AC. The script therefore selects the maximum semver heading — the
newest release section — which is the version the changelog is actually
claiming as current.

## Wiring

- `package.json`:
  - `version:check` → `bun run scripts/version-check.ts --check`
  - `docs:check` → `version:check` then `generate-docs.ts --check`, so the
    existing docs-sync gate is preserved and extended rather than replaced.
- `.husky/pre-commit` — runs the gate **after** `generate-docs.ts` has refreshed
  `CHANGELOG.md`, so a release bump that updates only one source cannot land.

The script has no third-party dependencies and is read-only. It does not
re-implement roadmap parsing or version ordering: `scripts/lib/roadmap-types.ts`
already exposes `loadRoadmapPair` (read `docs/roadmap.json`) and `sortVersions`
(including `parseVersionTag` semantics), and the gate imports both. It exports
`checkVersionConsistency(root)` and `newestVersionTag(tags)` so tests use
throwaway fixture trees instead of mutating the repository.

## Key files

- `scripts/version-check.ts` — the gate and its testable functions
- `scripts/lib/roadmap-types.ts` — reused `loadRoadmapPair` / `sortVersions`
- `packages/opencode/test/nocowboy/version-consistency-gate.test.ts`
- `package.json` — `version:check`, extended `docs:check`
- `.husky/pre-commit` — gate invocation

## Verification

- `bun scripts/version-check.ts --check` → `PASS version 1.21.0 (package,
  finished, roadmap, changelog)`, exit 0 on the current tree.
- `bun run version:check` → same PASS, exit 0.
- `bun run docs:check` → version gate PASS, then `Generated docs are in sync
  with docs/roadmap.json` and `known-issues.md version matches ... (1.21.0)`,
  exit 0.
- `cd packages/opencode && bun run test version-consistency-gate` → 1 file
  passed, 0 failed.
- `bun run typecheck` (root, turbo) → 14 tasks successful, 0 failed.
- `bun run scripts/quality-ratchet.ts` → passed.
- Tests cover: current tree pass, all-four-sources pass, package drift producing
  `FAIL version 1.20.5 != 1.21.0` and exit 1, empty finished folder, absent
  finished folder, newest-folder-by-semver selection, prerelease ordering,
  newest-CHANGELOG-section selection, skipping a trailing roadmap tag with no
  description, and a missing required source failing.

## Residual risk

The gate proves agreement, not release policy. It does not reject a patch
release that contains features (the `docs/ROADMAP.md` rule that `z` is only for
bug fixes), and it does not inspect git tags — only the versions recorded in the
four files above. Those remain review-time rules.
