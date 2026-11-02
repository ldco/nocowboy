# Known Test Failures — NoCowboy

**Date:** 2026-06-24 | **v0.6.1**

## Status after fixes

7 test files that were broken by `.kilo`→`.nocowboy` rebranding and indexing-as-first-class changes have been FIXED. They pass both individually and via the test-runner:

- [x] `config-validation.test.ts` — kilo.json → nocowboy.json paths
- [x] `workflows-migrator.test.ts` — `.nocowboy/workflows` path assertions
- [x] `rules-migrator.test.ts` — `.nocowboy/rules` path assertions
- [x] `project-id.test.ts` — `.nocowboy` path assertions
- [x] `permission/config-paths.test.ts` — `[".nocowboy/", ".opencode/"]` (no `.kilo`)
- [x] `config/indexing-default-plugin.test.ts` — indexing not in plugin list
- [x] `session-processor-empty-tool-calls.test.ts` — stubbed SessionSummary

## Remaining

~39 files show as FAIL in the parallel test-runner but pass individually. These are **pre-existing flaky failures** under high parallel load (231 files running simultaneously — database locks, session pollution, timeout races). Not caused by our changes.

**Root cause:** Missing test harness with proper Effect context isolation and dedicated test resources (database, MCP ports, SessionProvider).

**Fix needed:** `TestServer` harness (3-5 hours) — provides in-memory database, mock providers, isolated MCP ports.

## TUI render gap — closed 2026-11-02

The TUI had no CI-safe render level: `test/cli/tui/tui-headless.test.ts` spawned
a Python PTY driver and waited for its fixed timeout (~75 s per run in the
baseline), and none of the sidebar tabs or dialogs had frame assertions.

Closed by the two-tier harness (`docs/features/headless-tui-test-harness.md`):

- Level 1 — `test/cli/tui/headless-render.test.tsx` mounts the real provider
  stack, sidebar tabs (Info/Files/History/Templates/Settings) and two dialogs on
  `@opentui/solid`'s in-memory renderer; `4 pass`, ~5.6 s, no TTY and no
  `skipIf`.
- Level 2 — `test/cli/tui/tui-headless.test.ts` launches the real TUI through
  `@lydell/node-pty`, waits for a content-based ready frame and runs the toolbar
  and startup assertions; `4 pass`, ~6.8 s (was ~75 s).
- `test/cli/tui/pty-driver.py` is removed; `tui-comprehensive.test.ts` Part A
  uses the same node-pty harness (`20 pass`, ~7.3 s).

The remaining parallel-suite flakiness described above is unrelated to TUI
rendering and still needs the `TestServer` harness.
