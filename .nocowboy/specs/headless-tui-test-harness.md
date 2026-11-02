# Spec — headless-tui-test-harness

## Goal

Give the TUI a render test contract that runs in CI without a real terminal, and
one renderer seam shared by production and tests.

## Acceptance criteria

1. Level 1 (`@opentui/solid` in-memory renderer) mounts the real provider stack,
   the sidebar with all five tabs and two dialogs; assertions read captured frame
   content. Deterministic: no TTY, no escape timing, no fixed render delays.
2. Level 2 launches the real TUI through `@lydell/node-pty`, detects a ready
   frame from rendered output, and fails (never skips) when the PTY or process
   is unavailable.
3. `tui()` creates its renderer through an injectable factory;
   `mountTui`/`TuiProviders` are the single code path both production and tests
   use.
4. A render regression (missing tab, empty tab, broken dialog) changes the level
   1 frame and fails the test.
5. `bun run typecheck` is clean in the worktree; both levels pass with cited raw
   output and timing.

## Constraints

- No `skipIf` in new/changed tests.
- Do not touch `docs/roadmap.json`, `docs/roadmap-finished.json`,
  `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `.nocowboy/` (except this spec),
  `packaging/`.
- Extend the existing DONE harness; do not leave a parallel Python PTY path.
- Fix the root cause of any blocker surfaced by the harness, not the symptom.

## Verification

- `bun run typecheck`
- `bun test test/cli/tui/headless-render.test.tsx`
- `bun test test/cli/tui/tui-headless.test.ts`
- `bun test test/cli/tui`
