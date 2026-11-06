# Backlog grouped by release

## What

The backlog can carry more than one queue. A folder whose name is a version —
`docs/backlog/1.8.6/`, `docs/backlog/v1.9.0/`, `docs/backlog/2.0.0-rc.1/` — is a
release: every idea inside it is imported into `docs/roadmap.json` with that
release's version. Files in the backlog root belong to the next release.

```
docs/backlog/fix-typo.md          -> next release (1.9.0 -> v1.9.1)
docs/backlog/1.8.6/dev-mode.md    -> v1.8.6
docs/backlog/v1.9.0/lancedb.md    -> v1.9.0
docs/backlog/working/1.8.6/...    -> imported, still open
docs/backlog/finished/1.8.6/...   -> done or abandoned
```

## Why

Ideas used to be one flat pile. Scheduling happened by hand in `roadmap.json`
after the import, so the folder said nothing about intent and a release's scope
could only be read from the plan. Writing the intent into the directory layout
makes "what ships in 1.8.6" a `ls` away, and keeps a human's file next to the
release it was written for through the whole lifecycle.

## How it works

### Import (`packages/opencode/src/nocowboy/roadmap/backlog-import.ts`)

- `inboxFiles` reads root `.md` files plus one level of folders. `working/` and
  `finished/` are archives and never read.
- A folder name that is not a version (`notes/`, `scratch/`) is skipped with a
  warning — its files are not silently attributed to a release.
- `versionTag` normalizes `1.8.6` and `v1.8.6` to the roadmap tag `v1.8.6`.
- A folder idea gets `"version": "v1.8.6"`; a root idea gets
  `nextReleaseVersion` — the earliest release folder newer than
  `packages/opencode/package.json`, otherwise a patch bump of it. The import
  never invents a minor or major release.
- A release that is not in `versions` yet is registered by **tag only**, with
  no description. Release prose is the human's to write; a tool placeholder
  would leak into ROADMAP.md and CHANGELOG.md as the release name. Generated
  docs print the bare tag until the human writes the prose.
- Files move to `working/<release>/<id>.md`, so the grouping survives.

### Archive (`packages/opencode/src/nocowboy/roadmap/archive.ts`)

`working/1.8.6/dev-mode.md` → `finished/1.8.6/dev-mode.md`, and the feature's
`source` follows. A terminal feature no longer loses which release it belonged
to.

### Toolbar (`packages/opencode/src/nocowboy/components/`)

`file.list` is one level deep, so the toolbar reads each release folder
(`backlogGroupDirectories`) before deciding whether the import button can do
anything. Without that, a release's worth of ideas would leave the button
hidden.

## Verification

- `bun test test/nocowboy/backlog-import.test.ts` — tag normalization, semver
  order, next-release selection (folder, patch bump, none), per-release import,
  working/ mirroring, non-version folder warning.
- `bun test test/nocowboy/archive.test.ts` — release folder preserved into
  `finished/`.
- `bun test test/nocowboy/workspace-actions.test.ts` — toolbar sees an idea one
  level down and skips `working/` / `finished/`.
