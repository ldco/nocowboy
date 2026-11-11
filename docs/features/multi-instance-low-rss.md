# Multi-instance: several projects on one laptop without freezing

This feature makes NoCowboy predictable when more than one project/session is
open. It attacks the three causes of the freeze named in the backlog item:

1. an unbounded RSS per process;
2. one MCP process set per session;
3. one full TUI + server + MCP stack per project.

## 1. Memory budget (RSS ceiling)

### Configuration

```jsonc
{
  "budget": {
    // Existing cost caps keep working; this one is the process memory ceiling.
    "max_rss_mb": 1024,
    "warn_at_percent": 80
  }
}
```

- `budget.max_rss_mb` — hard RSS ceiling for **one NoCowboy process** (a TUI
  worker, or the shared server that hosts many project sessions), in MiB.
  This is a process/machine setting, so it is read from the **global** config
  (`~/.config/nocowboy/nocowboy.json`); per-project `budget` files still apply
  to their own cost caps.
- `budget.warn_at_percent` — shared warning threshold (default `80`).
- Environment override: `NOCOWBOY_MAX_RSS_MB` (used when config is absent).
- Precedence: explicit config → env → derived default.

### Default formula

There is no default RSS cap outside a harness scope (ADR-016). The ceiling
resolves in this order:

| Source | Value |
|---|---|
| `budget.max_rss_mb` | explicit operator cap |
| `NOCOWBOY_MAX_RSS_MB` | explicit operator cap |
| cgroup `memory.high` | the harness share minus 512 MiB of headroom |
| none of the above | unbounded, refusal only on real system pressure |

A fixed fraction of physical RAM (`RAM / 16`, at most 2048 MiB) is deliberately
gone: a normal session holds 2 to 3 GiB, so that number turned every admission
check into a false refusal (the 2026-11-11 outage). Without a container the
honest answer is that there is no boundary; admission refuses to start new heavy
work only when system free memory drops below the 512 MiB reserve. An operator
who wants a hard cap on an unsliced host sets `max_rss_mb`.

The harness share itself is 40 percent of physical RAM split across live
instances (ADR-014, `POOL_FRACTION = 0.4`): on a 31 GiB development machine the
pool is about 12.4 GiB, and a single instance may hold all of it.

### Surrender policy (deterministic, never silent OOM)

The monitor samples `process.memoryUsage().rss` every 15 s (timer is `unref`ed;
it never keeps a CLI process alive). The same state machine runs for every
process:

1. **below `warn_at_percent`** — do nothing.
2. **at/above `warn_at_percent`, below 100 %** — run relief hooks, force a GC,
   log one warning (`Memory budget warning: X of Y MiB used (Z%)…`). Relief is
   rate-limited to once per 30 s.
3. **at/above 100 %** — run relief hooks, force a GC, re-sample RSS.
   - If RSS is back under the ceiling: log recovery, unblock heavy subsystems.
   - If RSS is still over: set the heavy-subsystem gate and log one clear
     warning naming the numbers and the action
     (`… refusing to start new heavy subsystems (indexing, MCP proxies) until it
     falls back under the limit`).
4. **recovery** — the next sample under the ceiling clears the gate
   automatically. No restart is required.

Relief hooks currently registered:

- **indexing worker** — cancels an in-flight indexing pass, runs
  `PRAGMA shrink_memory` on the per-project SQLite vector store, and forces a GC.
- **idle indexing entries** — after 120 s without a request the worker disposes
  the manager and closes its database; a later `search` rehydrates from the
  stored config (see §4).

Heavy-subsystem gate:

- a **new indexing initialization** is rejected with the `memory-budget`
  indexing warning code (the session keeps running; only indexing refuses to
  grow);
- a **new MCP proxy process** is refused and the refusal is appended to the
  server's MCP log;
- an **existing** MCP proxy is still reused — a second session is never blocked
  by the budget, because reuse costs no new process.

The process is never killed by the budget. Refusing to grow is always safer
than the kernel OOM-killing every session on the laptop.

## 2. One server, many project sessions

The supported multi-project path already exists and is now covered by a test:

```bash
# one process for all projects
nocowboy serve --port 4096

# in another terminal, per project
nocowboy attach http://127.0.0.1:4096 --dir ~/work/project-a
nocowboy attach http://127.0.0.1:4096 --dir ~/work/project-b
```

- `serve` and `web` both call the single `Server.listen`; `web` is the same
  listener plus browser URL/QR output.
- Every request carries the project directory in `x-nocowboy-directory` (the
  SDK currently sends `x-kilo-directory`; both are accepted) or `?directory=`,
  and `InstanceStore` caches one instance **per directory** inside the same
  process.
- `nocowboy attach <url>` runs only the TUI client; it never starts a worker,
  a server, or an MCP stack.
- The plain `nocowboy [project]` path runs its own embedded worker: the
  automatic shared daemon was removed in 1.18.1 (ADR-009), so two TUI windows
  are two processes with two budgets. `nocowboy serve` + `attach` remains the
  explicit way to share one listener across projects.

Proof:

- `test/server/multi-instance-shared-server.test.ts` starts one listener, creates
  a session in two different project directories, and asserts both live on the
  same listener with per-project session lists.
- `src/nocowboy/cli/cmd/tui/attach.ts` only probes the URL and mounts the TUI
  client; it imports no worker, `Server.listen`, or MCP lifecycle, so `attach`
  cannot start a second stack.
- The daemon-reuse assertion moved out of scope with the daemon itself
  (1.18.1, ADR-009); the `serve` + `attach` topology above is its replacement.

## 3. Shared MCP set

Local MCP servers are process-level, not session-level:

- `McpLifecycle` owns a detached `proxy-standalone.mjs` per **server name**,
  with a pid file and a port map under `~/.nocowboy/mcp`.
- `startOne(name, …)` first checks `status(name)`. If the proxy is alive, it
  returns the existing PID/port. The single-flight map also collapses two
  concurrent starts for the same name.
- A second session therefore talks to the same proxy on the same port; it does
  not spawn a second launcher, a second child, or a second port.

Proof: `test/nocowboy/mcp-shared.test.ts` starts a fake MCP child through the
real lifecycle, calls `startOne` twice (two simulated sessions), asserts the
same PID, sends two `initialize` requests, and counts `/proc` entries matching
the proxy + port — exactly one proxy process serves both.

## 4. Background indexing: non-blocking and idle-friendly

- Indexing runs in a dedicated `Worker` (`src/nocowboy/indexing-worker.ts`), so
  SQLite/tree-sitter/embedding work cannot block the TUI or server event loop.
- Large synchronous sweeps use `runInChunks` (`src/nocowboy/cooperative.ts`),
  which yields to the loop between chunks. The worker also yields after each
  idle-entry disposal, so releasing many projects never monopolizes a turn.
- **Idle yield:** after `NOCOWBOY_INDEXING_IDLE_MS` (default 120 s) without a
  request, the worker cancels indexing, closes the database, disposes the
  manager, and emits an `idle` event. The init input is retained in memory (a
  few hundred bytes), so the next `search` rehydrates lazily instead of failing.
  `NOCOWBOY_INDEXING_IDLE_MS` accepts values >= 10 ms; the production default is
  120 s and the test sets 40 ms.

Proof:

- `test/nocowboy/cooperative.test.ts` runs 10 chunks while a heartbeat keeps
  getting turns between chunks (the loop stays responsive).
- `test/nocowboy/indexing-idle.test.ts` sets a 40 ms idle window, observes the
  `idle` event with `released: true`, then issues a `search` that rehydrates the
  manager and returns successfully.

## 5. Measurement

`test/nocowboy/multi-instance-rss.test.ts` starts one shared server, creates N
sessions in N project directories, and records total process RSS after each
session against the budget.

- Default N = **3** (CI proof). Configurable:
  `NOCOWBOY_MULTI_INSTANCE_SESSIONS=10`.
- Budget: `MemoryBudget.defaultMaxRssMb()` by default; override with
  `NOCOWBOY_MULTI_INSTANCE_RSS_BUDGET_MB`.
- Skipping is explicit only: `NOCOWBOY_MULTI_INSTANCE_RSS_SKIP=1`. There is no
  silent skip, so a regression cannot hide behind a green run.

Measured on this machine (31.0 GiB physical RAM, default ceiling 1981 MiB):

| N sessions | baseline | samples (MiB) | peak | budget | status |
|---|---|---|---|---|---|
| 3 | 396 MiB | 387, 389, 390 | **390 MiB** | 1981 MiB | ok |
| 10 | 315 MiB | 332, 356, 359, 360, 362, 364, 361, 366, 368, 370 | **370 MiB** | 1981 MiB | ok |

The laptop target is 5–10 sessions. Even at 10 sessions the shared process
stayed at ~0.4 GiB, well below the 2 GiB cap; the remaining per-session cost is
dominated by instance bootstrap and is released when an instance is disposed.
The measurement is a test, not a production monitor, so numbers are for the
current commit and machine; run it on the target laptop to set a sane
`max_rss_mb`.

### Reproduce

```bash
cd packages/opencode

# Budget + surrender policy
bun test test/nocowboy/memory-budget.test.ts
bun test test/nocowboy/memory-gate.test.ts

# Shared server (two projects, one listener) + shared MCP
bun test test/server/multi-instance-shared-server.test.ts
bun test test/nocowboy/mcp-shared.test.ts

# Non-blocking chunks + idle release
bun test test/nocowboy/cooperative.test.ts
bun test test/nocowboy/indexing-idle.test.ts

# N-session RSS (CI: 3, laptop: 5-10)
bun test test/nocowboy/multi-instance-rss.test.ts
NOCOWBOY_MULTI_INSTANCE_SESSIONS=10 bun test test/nocowboy/multi-instance-rss.test.ts

# Whole feature surface
bun run typecheck
```

## Design notes / trade-offs

- The budget is **process-level**, not per-session, because RSS is not
  attributable to one session without a profiler and the freeze is a
  process/laptop event. One shared server is the recommended topology; running
  N full TUI workers multiplies the ceiling by N, which is exactly what
  `serve`/`attach` avoids.
- Refusing new indexing/MCP is sticky only while the live sample is over the
  ceiling. Cache relief usually brings RSS down within one GC; if it does not,
  the user sees a precise warning instead of an OOM kill.
- `NOCOWBOY_MCP_DIR` exists for tests; production uses `~/.nocowboy/mcp`.
