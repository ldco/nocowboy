# Orphan run stop — project work needs a project window

The daemon (`.nocowboy/bin/nocowboy serve`) is shared by every TUI window and
outlives all of them on purpose: LSP, indexing and MCP are common and must not
be duplicated in every window. **Project work is not common.** A roadmap or a
long prompt belongs to the project whose window can watch it.

Before this rule, a run started from a TUI lived in the daemon as a fiber.
When that window died, the HTTP request was gone, but the fiber kept calling
tools, spawning workers and spending tokens. A new TUI then got
`A roadmap run is already active in session …` from a session that no longer
existed, because the daemon's in-memory `busy` status was still there.

## Rule

**No window of the project — no work in that project.**

Presence is tracked **per project directory**, not per process and not per
server:

- The SDK adds `x-kilo-directory` (the project directory) to every request,
  including the global event stream. `server/client-presence.ts` counts open
  SSE subscriptions per that directory.
- A goal records its project (`Goal.project`), and every live session runner
  records the instance directory it started in (`LiveRuns`).
- When a project's last event stream closes, the server waits
  `NOCOWBOY_CLIENT_GRACE_MS` (default 10 s) to absorb a reconnect, then
  `OrphanStop.projectGone(dir)`:
  1. pauses that project's goals (`auto: false`) so no continuation is injected;
  2. interrupts that project's in-flight runners so the current turn stops.
- **Other projects are untouched.** One project's window can die while another
  project keeps working.
- **A different window of the same project counts.** Project presence is the
  key: as long as any window of that project is open, its run may continue,
  because that window can open the session and the roadmap.
- When the *last* UI of any kind disconnects (`allClientsGone`), every armed
  goal and every live runner is stopped — nothing is left to supervise,
  including unowned CLI work that ran alongside a UI.

`LiveRuns` (`session/live-runs.ts`) is the process-wide map of busy runners. It
records the instance context at registration, so a sweep can cancel a run from
another project (and from a worktree) without re-loading that project's
instance. Subagents register their own runners under the same project, so they
die with it too.

Every TUI also sends a stable window id (`x-nocowboy-client`). It is not the
ownership key — the project is — but it names the window in logs and on a
goal (`Goal.client`) so a crash report can say which window armed the run.

## Consequences

- A paused run stays on disk with its turn counter. Pressing `/roadmap` in any
  window adopts it, re-arms it (`auto: true`) and hands it over through
  `Autopilot.resumeHandoff` — state, batch and audit debt included.
- `/roadmap` ignores goals created before the current server process started.
  Such a goal cannot have a runner here, so it must not block a new run.
- A connection that carries no directory is tracked as unnamed: it keeps
  presence alive, and only an all-clients-gone sweep may stop unowned work.
- Tests opt in with `NOCOWBOY_ORPHAN_STOP=1` (the sweep is disabled when
  `NODE_ENV=test`, like the scheduler, because test files share one process).

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `NOCOWBOY_CLIENT_GRACE_MS` | `10000` | How long a project must have no window before its work stops. |
| `NOCOWBOY_ORPHAN_STOP` | unset | `0` disables the sweep; `1` forces it on in tests. |
