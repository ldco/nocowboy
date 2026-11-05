# ADR-009: The shared daemon is removed — one embedded worker per TUI

**Status:** Accepted
**Date:** 2026-11-05
**Author:** NoCowboy Architect
**Supersedes:** the daemon-first decision that introduced
`packages/opencode/src/nocowboy/daemon/**`.
**Related:** `packages/opencode/src/nocowboy/cli/cmd/tui/thread.ts`,
`packages/opencode/src/nocowboy/cli/cmd/tui/worker.ts`,
`packages/opencode/src/nocowboy/config/config.ts`,
`packages/opencode/src/tool/shell.ts`, `packages/opencode/src/session/prompt.ts`,
`packages/core/src/models.ts`

## Context

The shared `nocowboy serve` daemon was introduced to make several TUI windows
share one LSP/index/MCP instance. Two real lifecycle bugs made it fail:

1. **Zombie event streams.** A dead client did not close its SSE stream, so
   `ClientPresence.count()` never reached zero and the idle watchdog never
   exited the daemon.
2. **Abort killed only the direct shell.** `bun run → test-runner → bun test`
   descendants were orphaned and kept running after the turn stopped.

Both were fixed directly — heartbeat liveness in the client, process-group
`SIGTERM`/`SIGKILL` escalation in `tool/shell.ts`, and a bounded
`SessionPrompt.cancel`. The fixes are valuable on their own and stay.

What did not survive is the architecture built around them. A shared daemon
turns every user operation into cross-process state: presence accounting,
heartbeat timeouts, an idle watchdog, a per-pid registry, port reuse and
in-place-rebuild races (a rebuilt binary keeps the old daemon's inode, flock
and port; the next launch "gives up attaching"). That machinery produced
whole-app failures after a release because a config key, a cache file or a
stale process could take the server down for every window at once. The
primary workflow — one terminal with N tabs, each in its own project — gains
nothing from one shared server: the projects are independent, so their LSP,
index and MCP instances are independent too.

## Decision

The shared daemon is removed. Every TUI process runs its own embedded worker
(`TuiThreadCommand` → `worker.ts` → `Server.listen` in-process) and stops it
when the process exits. Consequences of the removal are explicit:

- `packages/opencode/src/nocowboy/daemon/**`, `thread-daemon.ts`,
  `client-presence.ts`, `orphan-stop.ts`, `port-warning.ts` are deleted, and
  `RunCommand` no longer attaches to a daemon.
- `nocowboy serve` stays as an explicitly started server for scripts and
  remote clients; it is no longer spawned implicitly.
- The `daemon` key is removed from `Config.Info`. Existing global configs are
  migrated in place by `migrateRemoveDaemonConfig()` before validation, because
  the schema rejects unknown top-level keys and an un-migrated `daemon` key
  would otherwise fail startup with `Unrecognized key: daemon`.
- Per-project teardown on the last window is retained: closing the last TUI
  for a project stops that project's background processes.
- Turn cancellation keeps the fixes that outlived the daemon: process-group
  kill, bounded abort, and settlement of tool parts orphaned by a crash.

## Consequences

- One process owns its server, its state and its exit. A crash or upgrade in
  one window cannot strand another window's server.
- Memory cost is per window: N TUIs mean N copies of LSP/index/MCP. The
  targeted case (one terminal, N project tabs, one active project) keeps that
  bounded, and dev-DB retention plus per-project teardown bound the rest.
- The models cache is now written by several processes, so its writes must be
  atomic (temp file + rename). `ModelsDev.fetchAndWrite` does this; a
  truncated cache is also a catchable read error, never a defect.
- The embedded server remains the only server path, so tests and scripts use
  it directly instead of starting a daemon.
