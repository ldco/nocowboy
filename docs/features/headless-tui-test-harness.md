# Headless TUI test harness — two-tier contract + renderer seam

> Roadmap id: `headless-tui-test-harness`.

## Why

TUI render tests needed a real TTY. The only render coverage was a Python `pty`
driver that answered terminal capability queries, and each capture waited for the
driver timeout — `test/cli/tui/tui-headless.test.ts` took ~75 s in the baseline
(`docs/features/baseline-freeze.md`). Refactoring the TUI layers was unprotected:
a broken sidebar or dialog only failed in a terminal a human happened to open.

`@opentui/solid` already ships `testRender` / `createTestRenderer`
(`captureCharFrame`, mock input/mouse). The fix is not a new harness beside the
old one — it is one renderer seam shared by production and tests, plus a fast PTY
level for the real process.

## Two-tier contract

**Level 1 — deterministic, in memory** (`test/cli/tui/headless-render.test.tsx`)

- Mounts the real provider stack from `app.tsx` (`TuiProviders`) and the real
  `Sidebar`, `DialogAlert`, `DialogConfirm`.
- Clicks the actual tab labels and asserts the captured character frame for
  every sidebar tab: Info (session title, directory, brand), Files
  (`No changed files`), History (session list from the fake server), Templates
  (`/review` + description), Settings (`Code Indexing`, `MCP Servers`).
- Assertions are on frame content, not "did not throw": renaming a tab, dropping
  a section, or breaking the dialog stack changes the frame and fails the test.
- No TTY, no escape sequences, no timing intervals. Provider readiness is
  observed by polling the frame (`waitForText`), not by sleeping for a guessed
  interval.

**Level 2 — end-to-end on a real PTY** (`test/cli/tui/tui-headless.test.ts`)

- Launches `bun run --conditions=browser src/index.ts` through
  `@lydell/node-pty` at 140×45, answers the terminal queries OpenTUI waits for,
  and detects readiness from the rendered frame.
- Asserts alternate screen, true-color output, database migration, the
  permanent prompt toolbar order, and the absence of known fatal errors.
- `skipIf(...)` is gone. A missing PTY or a process that exits before the ready
  frame fails with the captured output.

`test/cli/tui/tui-comprehensive.test.ts` Part A was migrated to the same harness
and now runs from one capture instead of four Python spawns.

## The seam

`src/cli/cmd/tui/renderer.ts`:

```ts
export type TuiRendererFactory = (config: CliRendererConfig) => Promise<CliRenderer>
export const createTuiRenderer: TuiRendererFactory = (config) => createCliRenderer(config)
```

`app.tsx`:

- `TuiProviders` — the provider tree (keymap, args, exit, KV, toast, route, TUI
  config, SDK, project, sync, i18n, theme, local, prompt stores, dialogs,
  command palette, editor). Used by both `tui()` and the tests.
- `mountTui(input, options)` — resolves a renderer through
  `options.createRenderer ?? createTuiRenderer`, then mounts `TuiProviders` on it.
  Returns `{ renderer, dispose }`.
- `tui(input, options)` — the process entry point; it wires `Ctrl+C`/exit and
  calls `mountTui` with the production factory. `worker.ts` remains the server
  worker and is untouched: the renderer is created in `app.tsx`, which is where
  `tui()` actually runs.

The level-1 harness injects a factory that returns
`createTestRenderer({...}).renderer`; production injects `createCliRenderer`.
Both then go through the same `mountTui` + `TuiProviders` code.

## Bun / node-pty compatibility

Bun's `tty.ReadStream` closes the pty master shortly after start, so node-pty's
children receive SIGHUP immediately unless they exit within a few milliseconds:
`/bin/sleep 3`, `python3 -c ...`, `node -e ...` and the TUI all died in ~10 ms.
`fs.ReadStream` on the same fd never emits data under Bun.

`test/cli/tui/pty-harness.ts` keeps node-pty's fork and replaces the read stream
with a no-op while reading the same master fd directly via `fs.read`. That is the
only Bun-specific code; the PTY itself is still `@lydell/node-pty`.

## Root fixes surfaced by the harness

- `context/kv.tsx`: the state-directory `mkdir` was fire-and-forget before the
  file lock, so a fresh data dir raced and logged `ENOENT` on every first TUI
  start. It is now awaited before the lock.
- `plugin/slots.tsx`: before the plugin runtime initialises, a slot returned
  `null` and discarded the host's default children (the sidebar title lived
  inside `TuiPluginRuntime.Slot`). Slots now pass children through until the
  plugin registry replaces the view, so headless mounts and a not-yet-started
  runtime render the default UI instead of erasing it.

## Key files

- `packages/opencode/src/cli/cmd/tui/renderer.ts` (new)
- `packages/opencode/src/cli/cmd/tui/app.tsx` (`mountTui`, `TuiProviders`, factory option)
- `packages/opencode/src/cli/cmd/tui/context/kv.tsx` (state-dir race)
- `packages/opencode/src/cli/cmd/tui/plugin/slots.tsx` (children fallback)
- `packages/opencode/test/cli/tui/headless-harness.tsx` (new)
- `packages/opencode/test/cli/tui/headless-render.test.tsx` (new, level 1)
- `packages/opencode/test/cli/tui/pty-harness.ts` (new, node-pty + Bun shim)
- `packages/opencode/test/cli/tui/tui-headless.test.ts` (level 2, rewritten)
- `packages/opencode/test/cli/tui/tui-comprehensive.test.ts` (Part A migrated)
- `packages/opencode/test/cli/tui/pty-driver.py` (removed)
- `packages/opencode/tsconfig.json` (`@modelcontextprotocol/sdk/*` type path for
  the packaging tests that `tsgo` also compiles)

## Verification (worktree, 2026-11-02)

```
$ bun run typecheck
 Tasks:    14 successful, 14 total
 Time:     7.904s
```

```
$ cd packages/opencode && bun test test/cli/tui/headless-render.test.tsx
 4 pass
 0 fail
Ran 4 tests across 1 file. [5.56s]
```

```
$ cd packages/opencode && bun test test/cli/tui/tui-headless.test.ts
 4 pass
 0 fail
Ran 4 tests across 1 file. [6.76s]
```

```
$ cd packages/opencode && bun test test/cli/tui/tui-comprehensive.test.ts
 20 pass
 0 fail
Ran 20 tests across 1 file. [7.31s]
```

```
$ cd packages/opencode && bun test test/cli/tui
 134 pass
 0 fail
Ran 134 tests across 24 files. [22.29s]
```

## Residual risk

- `@lydell/node-pty` has types that its `exports` map cannot resolve; the harness
  imports the `IPty` type behind `@ts-expect-error`, matching
  `src/pty/pty.node.ts`. The runtime surface used is small (`spawn`, `fd`,
  `write`, `kill`, `onExit`).
- The Bun shim assumes the pty fd stays readable through `fs.read` until `EIO`.
  That is exercised by every level-2 run on Linux; Windows uses ConPTY and the
  shim is a no-op there because node-pty uses a Windows terminal implementation.
- Level 2 settles 750 ms after readiness to collect the full frame; readiness
  itself is content-based, so a render regression cannot pass silently.
- The first-run 152-ФЗ consent dialog appears in the PTY capture because the
  test data dir is empty. It is part of the real startup path and is not
  asserted.
