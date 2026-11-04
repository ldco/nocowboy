# Interrupted tool parts are settled, not frozen

Status: implemented 2026-11-04 (v1.17.0)

## Problem

A tool runs in the server process. If the process dies mid-tool (crash, daemon
restart, the 2026-11-04 NVMe incident), the persisted tool part keeps
`state.status = "running"` and the assistant message keeps no `time.completed`.
Nothing reconciles that on the next start, so the TUI renders a spinner for a
tool call that no process is executing — across GUI restarts. Aborting a turn
had the same race: the abort signal stops the tool, but the processor may
already be gone when the result would be written, leaving the part `running`.

## Fix

- `Session.settleInterrupted({ sessionID })` pages the newest messages and,
  when the session has **no live runner** (`LiveRuns`), turns every
  `running`/`pending` tool part into `error: "Interrupted by a restart"` with a
  finished time, and completes the assistant message with
  `MessageAbortedError`.
- `Session.messages` runs the same settlement on the items it just loaded, so
  opening a session after a crash repairs it immediately.
- `SessionPrompt.cancel` calls `settleInterrupted` after cancelling the runner
  and emits part/message events, so an open transcript updates without a
  reload.

The live-run guard is the safety property: a part is never touched while a
runner for that session is registered.

## Verification

- `packages/opencode/test/session/messages-pagination.test.ts` — a running tool
  part becomes an error and its message completes; a session with a live run is
  left untouched.
- typecheck clean.
