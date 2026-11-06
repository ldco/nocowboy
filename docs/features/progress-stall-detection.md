# Progress-Stall Detection and Problems View

> Roadmap id: `progress-stall-detection` — status is tracked in `docs/roadmap.json`.

## Description
The hang watchdogs catch silence. This feature catches the other failure: an
agent that is alive and answering but is not moving work — no successful tool
calls, no file changes, no git diff changes, no task status changes — while the
session keeps burning tokens.

`packages/opencode/src/nocowboy/agent-teams/progress.ts` is the pure detector.
It has no bus, no filesystem and no clock of its own: callers push facts and
read a snapshot, so every rule is testable with a fake clock.

| Fact | API | Source marker |
| --- | --- | --- |
| Successful tool call | `mark(id, "tool")`, `endTool(id, true)` | `tool` |
| File edit | `markEdit(id, file)` | `edit` |
| Git diff change | `markGitChange(id, fingerprint)` | `git` |
| Task status change | `markTaskStatus(id, taskID, status)` | `status` |

State precedence is deterministic:

1. `zombie` — the process is gone (`markProcessDead`).
2. `waiting` — a permission prompt or a user question is pending. Never
   `stalled`, no matter how long the human takes.
3. `working` — a tool call is in flight. A long single tool call is legitimate
   progress; its own watchdog owns the runaway case. `heartbeat` keeps the
   activity clock fresh without counting a new fact.
4. `loop` — the same progress fingerprint repeated `loop_repeats` times inside
   `loop_window_ms`.
5. `stalled` — the last progress fact is at least `stall_ms` old (boundary is
   inclusive).
6. `working` — anything newer.

The threshold is configurable and validated by `resolveProgressConfig`:

```json
{
  "progress": {
    "stall_ms": 600000,
    "loop_repeats": 5,
    "loop_window_ms": 600000
  }
}
```

The config schema enforces the same ranges at parse time, and
`resolveProgressConfig` throws instead of silently clamping. Ranges: stall
1000..86400000 ms, loop repeats 2..100, loop window 1000..86400000 ms.

`packages/opencode/src/nocowboy/agent-teams/progress-source.ts` adapts the
existing TUI session snapshot (messages, tool parts, pending
permissions/questions, `session.diff`, todos) to the detector. It records only
changes, so polling the same snapshot every second cannot keep a stuck agent
alive. It seeds an unseen session from the newest tool end, so opening the tab
after five minutes of silence shows a five-minute-old agent, not a fresh one.
It also replays finished tool signatures once, so a loop that already happened
before the tab opened is recognised on the first snapshot.

The sidebar gets a **Problems** tab that groups active agents as
`working / waiting / stalled / loop / zombie` and offers two actions:

- **nudge** — `nudgeAgent` sends a message through the existing agent-team
  mailbox (`AgentMailbox.send`).
- **handoff** — `handoffAgent` writes a `nutausik_handoff_save` record with the
  agent state, so the next step can load it with the existing
  `nutausik_handoff_load`. No new transport.

## Key files
- `packages/opencode/src/nocowboy/agent-teams/progress.ts`
- `packages/opencode/src/nocowboy/agent-teams/progress-source.ts`
- `packages/opencode/src/nocowboy/agent-teams/actions.ts`
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/problems-view.tsx`
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
- `packages/opencode/src/config/config.ts`
- `packages/opencode/test/nocowboy/progress-stall.test.ts`
- `packages/opencode/test/nocowboy/progress-actions.test.ts`
- `packages/opencode/test/nocowboy/cli/cmd/tui/problems-view.test.tsx`

## Verification
- `bun test test/nocowboy/progress-stall.test.ts` — fake-clock stall at the
  exact boundary, long tool call, permission wait, cleared wait, loop window,
  zombie precedence, config boundaries, snapshot source change detection.
- `bun test test/nocowboy/progress-actions.test.ts` — a real mailbox write and
  delegation to the existing handoff record.
- `bun test test/nocowboy/cli/cmd/tui/problems-view.test.tsx` — stalled agent
  rendering, nudge/handoff callbacks, working rows have no actions.
- `bun run typecheck` — clean.
