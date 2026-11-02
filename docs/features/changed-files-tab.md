# Changed-files tab

> Roadmap id: `changed-files-tab`.

## Why

The Info tab rendered the session's changed files as its sixth section
(`feature-plugins/sidebar/files.tsx`, order 500): a heading, a `>2` collapse
toggle and the full per-file list. That made Info overloaded — a session summary
tab doubled as a diff browser.

The list now has its own sidebar tab. Info keeps a single compact line so the
session state stays glanceable.

## What

- New sidebar tab `changed` (`"info" | "changed" | "history" | "commands" | "settings"`):
  - declared on `SidebarTab` and the `TabBar` entries;
  - reachable with the existing `alt+left` / `alt+right` tab bindings because it
    is part of `tabKeys`;
  - renders the full, scrollable changed-file list with per-file `+add` / `-del`;
  - clicking a file opens the existing diff dialog (`DiffViewer`, the same
    component the timeline uses) via `dialog.replace`.
- Info's `files.tsx` section is now one line: `N files (+X/-Y)` (ru:
  `файлов: N (+X/-Y)`). The `>2` expand/collapse behaviour is removed.
- i18n keys added in both dictionaries:
  `sidebar.changed`, `sidebar.changedFilesSummary`, `sidebar.noChangedFiles`.

## Design

`component/changed-files.tsx` holds the two presentational views and the pure
helpers:

- `toChangedFiles` drops legacy diff entries without a path (they were already
  filtered by the plugin API and cannot be opened).
- `changedFilesTotals` / `changedFilesSummary` produce the one-line summary.
- `ChangedFilesSummary` — Info's single line; hides when the diff is empty.
- `ChangedFilesTab` — the scrollable list; takes the theme and an `onOpen`
  callback so it has no provider dependency and can be rendered by `testRender`.

`routes/session/sidebar.tsx` reads `sync.data.session_diff[sessionID]`,
normalises it with `toChangedFiles`, and opens
`<DiffViewer content={formatDiff(file)} />` on click. `formatDiff` and
`DiffViewer` are now exported from `routes/session/dialog-timeline.tsx` — the
existing viewer is reused, not duplicated.

## Key files

- `packages/opencode/src/cli/cmd/tui/component/changed-files.tsx` (new)
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx`
- `packages/opencode/src/cli/cmd/tui/routes/session/dialog-timeline.tsx`
- `packages/opencode/src/cli/cmd/tui/feature-plugins/sidebar/files.tsx`
- `packages/opencode/src/nocowboy/ui/i18n.ts`
- `packages/opencode/test/cli/tui/changed-files-tab.test.tsx` (new)

## Verification

Run in the worktree:

```
bun run --cwd packages/opencode typecheck
```

Result: clean (`tsgo --noEmit`, no output).

```
cd packages/opencode && bun run script/test-runner.ts changed-files-tab
```

Result: `1 files | 1 passed | 0 failed` (5 tests) — the summary line renders `3 files (+18/-5)`
and no file names (Info), the tab renders every file with `+add`/`-del`, a mouse
click on a row calls `onOpen`, and an empty diff shows the fallback text.

```
cd packages/opencode && bun run script/test-runner.ts "cli/tui"
```

Result: `23 files | 23 passed | 0 failed` (`tui-headless.test.ts` was flaky on
the first attempt and passed on retry).
