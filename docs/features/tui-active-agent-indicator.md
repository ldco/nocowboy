# TUI active agent indicator

> Dynamically shows the agent that is running the turn, including `#route:` switches.

## What was wrong

The prompt bar rendered `local.agent.current()` — the agent selected with Tab.
A `#route:` handoff does not touch that client-side selection: the server
resolves `agentOverride` inside `SessionPrompt.runLoop` and records the routed
agent on the assistant messages it creates. The UI therefore kept showing
`auto` for the whole routed turn even though `worker`/`reviewer`/`architect`
was actually running.

Reading the session's initial agent as a fallback would only move the bug: after
a routed turn the display would stick to the first agent forever. The indicator
needs the live agent while the turn runs and the manual selection when it does
not.

## Source of truth

Every message (user and assistant) carries the `agent` field. The server writes
the canonical agent name on each assistant message in
`packages/opencode/src/session/prompt.ts` (`msg.agent = agent.name`, where
`agent = overrideAgent ?? agents.get(lastUser.agent)`), and publishes it as a
`message.updated.1` sync event. `SyncProvider` already stores those messages and
keeps them ordered; `session.status` events mark the session busy/idle.

So the live source is:

- **busy/retry status + newest message** → `message.agent` (the running agent);
- **idle status** → no running agent, fall back to `local.agent.current()`.

No parallel state and no new event: the indicator reads the state the TUI
already maintains.

## What changed

- `packages/opencode/src/cli/cmd/tui/component/prompt/active-agent.ts` — new
  pure `activeAgent({ status, messages })` helper implementing the rule above.
- `packages/opencode/src/cli/cmd/tui/component/prompt/index.tsx` — the prompt bar
  now derives `liveAgent` from session status + messages and `displayAgent`
  (live agent resolved against the synced agent list, else the manual
  selection). The agent name, border highlight, spinner and metadata fades all
  use `displayAgent()`.
- `packages/opencode/test/cli/tui/active-agent.test.ts` — unit coverage for the
  rule: idle, busy start, routed hop, and return to idle.
- `packages/opencode/test/cli/tui/active-agent-indicator.test.tsx` — headless
  render test driving the real providers and real sync event path: the frame
  shows `Auto`, `Worker` after the Tab action, `Worker` during a routed turn,
  `Plan` after another hop, then `Auto` again once the turn is idle.

Returning to `auto`: the server's runner sets `session.status` back to `idle`
when the whole prompt work (including every routed hop) completes. With the
status idle, `activeAgent` returns `undefined` and `displayAgent` falls back to
`local.agent.current()`. The indicator never reads a session-creation value and
never sticks to the last message's agent.

## Verification

```sh
cd packages/opencode
bun test test/cli/tui/active-agent.test.ts test/cli/tui/active-agent-indicator.test.tsx
```

```
 5 pass
 0 fail
 14 expect() calls
Ran 5 tests across 2 files. [2.83s]
```

Before the fix, the render test fails while the routed turn is busy:

```
error: timed out waiting for "Worker" after 5000ms; last frame:
┃  Auto  · No provider selected Connect a provider
```

Existing TUI tests touched by the prompt change:

```sh
bun test test/cli/tui/headless-render.test.tsx test/cli/tui/prompt-submit-race.test.ts \
  test/cli/cmd/tui/prompt-history.test.ts test/cli/cmd/tui/prompt-part.test.ts \
  test/cli/cmd/tui/prompt-traits.test.ts
```

```
 21 pass
 0 fail
 44 expect() calls
Ran 21 tests across 5 files. [6.11s]
```

Workspace typecheck:

```sh
bun run typecheck
```

```
 Tasks:    14 successful, 14 total
```
