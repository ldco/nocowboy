# Bounded daemon lifecycle

Status: implemented 2026-11-04
Plan: `.nocowboy/plans/1793801330782-bounded-daemon-lifecycle.md`

## Problem

`nocowboy` starts a shared background `serve` daemon so that every TUI attaches
to one server. Only `daemon.json` (one daemon) was tracked, `status()` marked a
live-but-slow process stale after a single 2 s health timeout, and a restart
launched a new daemon even when the old one had not died. On 2026-11-04 this
left 17 daemons and ~5–8 GB RSS alive; RAM and swap were exhausted and the GPU
terminal crashed.

The four guarantees below are independent; any one alone is insufficient.

## D1 — wait for real death before spawning

`daemon.ts:terminate` sends SIGTERM, waits the grace period, escalates to
SIGKILL and **polls until the pid is actually gone**. `waitDead` returns a
boolean; it never returns early while the process lives. `run()` refuses to
start a replacement while the old pid cannot be confirmed dead, and keeps the
`daemon.json` record in that case (the file is the only handle to the process).
`stop()` behaves the same way.

## D2 — per-daemon registry + sweep on start

Every daemon writes `~/.local/state/nocowboy/daemons/<pid>.json` on startup
(`pid`, `port`, `startedAt`, `cwd`, `buildId`, `clients`) and removes it on
graceful shutdown. `daemon.json` is unchanged and still the reuse record; the
registry is additive.

Before a new daemon is launched, `Daemon.sweep()`:

- runs in parallel for every candidate;
- drops registry files whose pid is dead;
- kills a tracked daemon with `clients: 0`;
- preserves a daemon with a connected client (`clients > 0`);
- on Linux, scans `/proc/<pid>/environ` for `KILOCODE_FEATURE=daemon` (same user
  only) and kills env-marked daemons that are not tracked at all. Other
  platforms use the registry files only.

Deleting the `daemons/` directory resets the registry.

## D3 — self-terminate when idle

Config:

```json
{ "daemon": { "idleTimeoutMinutes": 10 } }
```

Read from the global config by `nocowboy serve` when it was spawned as a daemon
(`KILOCODE_FEATURE=daemon`). `0` disables. A manually started `nocowboy serve`
is never self-terminated.

`DaemonWatchdog` counts down only while no event-stream client is connected
(`ClientPresence`) and no work is in flight (`LiveRuns` and
`BackgroundProcess.activeCount()` — `background_process` counts as a live
client). At expiry it runs the normal shutdown path (drain ingest, dispose
instances, stop the server) and exits. A 30 s deadline forces the exit if the
drain hangs.

## D4 — no stale flap on one probe

`Daemon.status()` probes `/global/health` up to three times (2 s each, 300 ms
apart) and stops retrying early only if the pid itself is gone. A daemon that
answers on the second retry is reused. Reasons still distinguish
`process is not running` from `health check failed after N attempts`; version,
replaced-executable and build-id checks are unchanged.

## D5 — dev DB retention

`nocowboy db prune --days N [--dry-run]` deletes `message`, `part` and
`session_message` rows older than the cutoff, then VACUUMs and truncates the
WAL. The dry run prints the current size and an estimated size after the prune
without deleting anything. `nocowboy db vacuum` only reclaims space.

The dev database `~/.local/share/nocowboy/nocowboy-dev.db` was 2.66 GB on
2026-11-04 (142k messages / 621k parts / 2242 sessions). It is not deleted by
these commands; run `db prune --days 30` to shrink it.

## Tests

- `test/nocowboy/daemon/lifecycle.test.ts` — SIGTERM→SIGKILL, wait-until-dead,
  refusal to spawn while the old pid lives.
- `test/nocowboy/daemon/registry.test.ts` — seeded registry + env-marked
  orphan, client-bearing daemon preserved, malformed entries dropped.
- `test/nocowboy/daemon/watchdog.test.ts` — fake-clock idle shutdown, busy/LiveRun
  guard, `0` disables.
- `test/nocowboy/daemon/status-retry.test.ts` — second-probe success is reused,
  consistent failure is stale after all retries.
- `test/nocowboy/daemon/retention.test.ts` — dry-run counts/sizes, prune keeps
  newer rows, VACUUM shrinks the file.
