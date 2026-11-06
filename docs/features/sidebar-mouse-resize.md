# Sidebar mouse resize — one-way, from the divider

The session sidebar used to be a hardcoded 42 columns wide; the only way to
change it was Ctrl+X b (hide/show) and the transcript width was computed from
the same constant. The sidebar now has a live width that can be enlarged with
the mouse and never shrunk below its base width.

## What it does

- A one-column vertical divider (`│`) sits on the sidebar's left edge. The
  sidebar is anchored to the RIGHT in every screen (home, session, files…), so
  opening a chat never flips the layout. Pressing the divider starts a drag,
  moving the pointer updates the width live, releasing it commits the value.
- Width from the pointer: `width = terminalWidth - pointerColumn - 1`. The
  clamp is strictly one-way:
  `Math.max(DEFAULT_WIDTH, Math.min(MAX_WIDTH, width))`, where
  `DEFAULT_WIDTH = 42`. Dragging the divider LEFT grows the sidebar; dragging
  it right past the base width snaps back to 42 — the panel never narrows.
- `MAX_WIDTH` (80) is also bounded by the terminal so the main panel always
  keeps at least 40 columns and can never collapse:
  `max = min(80, terminalWidth - 40 - 1)`.
- During a drag the divider switches to the accent color; at rest it uses the
  normal border color.
- The width is persisted in the TUI kv store under `sidebar_width` **only when
  the drag ends**, so a drag is a single write. It is restored on startup and
  survives session switches and hide/show.
- Ctrl+X b is unchanged: hiding keeps the current width and showing restores
  it. In a narrow terminal (`wide() === false`) the sidebar keeps its old
  overlay presentation and resize is disabled — no divider is rendered.

## Layout

The transcript fills the left cell, then the divider, then the right-anchored
sidebar. The same row is used by the session route and by the application shell
(home / files / editor / git / db / api), so the panel sits on the right and
drags identically everywhere. `contentWidth` subtracts the real sidebar width
plus the divider column and the transcript's 4 columns of padding, so text wraps
to exactly the visible panel width.

## Key files

- `packages/opencode/src/nocowboy/cli/cmd/tui/context/sidebar-state.tsx` —
  `DEFAULT_SIDEBAR_WIDTH`, `MAX_SIDEBAR_WIDTH`, `MIN_MAIN_WIDTH`,
  `sidebarWidth`/`sidebarDragging` signals, `sidebarWidthFromPointer`,
  `clampSidebarWidth`, and `useSidebarResize` (live drag + kv write on end).
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx` —
  root `width={sidebarWidth()}` and the exported `SidebarDivider`.
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/index.tsx` —
  row drag/up handlers, wide-mode divider render, real-width `contentWidth`.
- `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx` — the shell-level
  sidebar renders the same divider and row drag handlers; the narrow overlay
  backdrop uses the same width as the sidebar it covers.

## Verification

- `packages/opencode/test/nocowboy/cli/cmd/tui/sidebar-resize.test.tsx` mounts
  the real session route with the headless renderer and asserts:
  - the sidebar stays on the right of the divider;
  - drag left stops at `MAX_WIDTH`; drag right clamps at `DEFAULT_WIDTH`;
  - the divider changes color while dragging;
  - hide/show via `toggle()` preserves the width;
  - a 100-column terminal keeps the overlay and ignores drags.
- `cd packages/opencode && bun test test/nocowboy/cli/cmd/tui`
- `bun run --cwd packages/opencode typecheck`
