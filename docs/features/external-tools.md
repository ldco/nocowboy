# External tools: Git, DB, API (embedded TUI + agent tool)

The three work screens run a real terminal UI **inside** NoCowboy. The tool does
not replace the app: the tab header, tab bar, sidebar and every other panel stay
on screen. The agent gets a separate structured tool instead of the TUI.

## Embedded TUI

| Screen | Primary | Fallback | License |
|---|---|---|---|
| Git | `lazygit` | `gitui` | MIT |
| DB | `lazysql` | `dblab`, `harlequin` | MIT |
| API | `Posting` (`posting`) | `ATAC` (`atac`) | Apache-2.0 / MIT |

How it works:

1. `ExternalToolScreen` resolves the first binary on `PATH`.
2. `EmbeddedTerminal` spawns it in a PTY (`#pty`, `xterm-256color`) sized to the
   panel.
3. `@xterm/headless` parses ANSI/VT output into a cell grid.
4. `terminal/buffer.ts` snapshots the visible viewport into styled runs and
   `embedded-terminal.tsx` renders them as OpenTUI text spans.
5. Keys are intercepted at the keymap layer with high priority. Tab, arrows,
   function keys and app shortcuts go to the child; `Ctrl+C` (exit) and
   `Ctrl+B` (sidebar) stay with NoCowboy; `Ctrl+\` returns to the tabs.
6. SGR mouse reports are forwarded when the child enables mouse tracking, with
   panel-relative coordinates.
7. A dialog opened over the screen keeps the keyboard: the terminal intercept
   yields while `dialog.stack` is non-empty.
   `EmbeddedTerminal` renders one `TextRenderable` per row and updates its
   `StyledText` content in place; it does not recreate a span tree per frame.
   Hover motion is dropped (a pressed button is required), and the render
   throttle is 33 ms. On the Git tab the wheel is translated to Up/Down because
   lazygit does not scroll on SGR wheel events inside a PTY.
8. lazysql's tview buttons only focus on a click; their actions are bound to
   shortcuts. `terminal/lazysql.ts` reads the button row under the click and
   sends `N`/`C`/`E`/`D`/`Q`, F1/F2 or Esc, so the connection manager and the
   connection form are mouse-operable.
9. A mouse click must not leave OpenTUI's native text-selection highlight.
   `renderer.clearSelection()` runs on mouse-up at the app root, in the embedded
   terminal, in dialogs, on editor toolbar buttons and on the sidebar overlay;
   `Selection.copy` also clears a selection with no text.

Resize: the panel's `onSizeChange` calls `xterm.resize()` and `pty.resize()`, so
lazygit reflows instead of clipping.

Exit: the final frame stays visible with a `process exited · Enter — run again`
overlay. Enter restarts the same command in the same panel.

Nothing is added to `package.json` for lazygit/lazysql/Posting. The terminal
renderer itself is `@xterm/headless` (MIT), a library, not an external tool.

Selection override: `NOCOWBOY_GIT_TOOL`, `NOCOWBOY_DB_TOOL`,
`NOCOWBOY_API_TOOL`. Context:

- DB: `NOCOWBOY_DATABASE_URL` / `DATABASE_URL`, or `NOCOWBOY_DB_FILE`;
- API: `NOCOWBOY_API_COLLECTION`;
- Git: the project directory.

A missing binary shows a per-platform install command and the project URL.
Switching away and back re-resolves it.

## Agent tool

`devtools` (`src/nocowboy/tool/devtools.ts`) is the machine face of the same
three areas:

- **JSON output** for `git_context`, `git_status`, `git_log`, `db_schema`,
  `db_query`, `http_request`; `git_diff` returns a patch string with a
  `truncated` flag.
- **Bounded by default**: `git_log` 10 commits, `db_query` 100 rows, HTTP body
  8 KiB, diff 16 KiB. `limit` / `max_bytes` raise a bound explicitly.
- **Read-only by default**: `db_query` refuses `INSERT/UPDATE/DELETE/DDL/...`
  unless `read_only: false` is explicit; a write then goes through the normal
  `bash` permission (`db_query <driver> write`), so read-only agents deny it.
- **Schema before data**: `db_schema` returns tables/views and columns without
  row data.
- **One call per question**: `git_context` returns branch, the
  staged/unstaged/untracked/conflict split, the last five commits and a diffstat
  in a single call.
- **Structured failure**: a missing `git`/`sqlite3`/`psql`/`mysql` returns
  `{ "error": "missing_binary", "install": "..." }` instead of raw stderr.

Database selection falls back to `NOCOWBOY_DATABASE_URL`, `DATABASE_URL`, or
`NOCOWBOY_DB_FILE`. Supported drivers: SQLite (`sqlite3`), PostgreSQL (`psql`),
MySQL/MariaDB (`mysql`).

HTTP: only `http://` and `https://`, default timeout 30 s, response body capped,
redirects followed.
