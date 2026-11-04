# Activity tab: stop/restart processes, stop a turn

Status: implemented 2026-11-04 (v1.17.0)

## What the Activity tab shows

`routes/session/sidebar.tsx` → `ActivityTab` already listed every tool run.
It now also renders the session's **background processes** (started by the
`background_process` tool) with status, PID and the project they belong to.

## Controls

- `[остановить]` / `[stop]` — `backgroundProcess.stop` for that process;
  SIGTERM to the process group, SIGKILL after the grace period (the server
  implementation already did this; the tab only surfaces it).
- `[перезапустить]` / `[restart]` — stop and relaunch with the original command.
- `[прервать ход]` / `[stop turn]` — on a running tool row, aborts the session
  turn (`session.abort`), which reaches the tool through `ToolCancellation`.
- Terminal processes (`exited`, `failed`, `stopped`) show no actions.

Errors surface as toasts; the busy kind is shown in place of the label while
the request runs.

## Multiple windows

The daemon is shared (one `daemon.json`, protected by a per-user flock), so any
number of terminals/tabs attach to the same server. Presence is tracked per
project directory:

- closing one window of a project does nothing while another window of that
  project is open;
- closing the project's **last** window stops its runs, pauses its goals and
  stops its background processes;
- `allClientsGone` additionally stops unattended work with no owner;
- the daemon then exits after `daemon.idleTimeoutMinutes` (default 10, local
  config set to 0.5 min = 30 s).

Sessions are shared by every window of the project; prompts to the same session
are serialized by the prompt queue. A second `/roadmap` run in the same project
is refused and handed over to the live conductor.

## Verification

- `test/nocowboy/background-process.test.ts` — `stopProject` terminates and
  forgets every process of the instance.
- `test/nocowboy/client-presence.test.ts` — per-project window counts, two
  projects closing together, last-client sweep.
- `test/nocowboy/i18n.test.ts`, `test/cli/tui/roadmap-sidebar.test.tsx` — UI keys
  and sidebar render.
