// nocowboy_change - fd probe: install the worker guard first in the server thread.
import { mark as fdMark } from "@/nocowboy/diagnostics/fd-probe"
import { Installation } from "@/installation"
import { Server } from "@/server/server"
import * as Log from "@nocowboy/core/util/log"
import { InstanceRuntime } from "@/project/instance-runtime"
import { Rpc } from "@/util/rpc"
import { upgrade } from "@/cli/upgrade"
import { Config } from "@/config/config"
import { GlobalBus } from "@/bus/global"
import { ServerAuth } from "@/server/auth"
import { heapSnapshot } from "./heap-snapshot-rpc"
import { Heap } from "@/cli/heap"
import { AppRuntime } from "@/effect/app-runtime"
import { ensureProcessMetadata } from "@nocowboy/core/util/opencode-process"
import { Effect } from "effect"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { Sessions } from "@/nocowboy-sessions/sessions" // nocowboy_change - T0.7 shutdown drain
import { MemoryBudget } from "@/nocowboy/budget"
import { SessionCompaction } from "@/session/compaction"
import { SessionID } from "@/session/schema"
import { InstanceStore } from "@/project/instance-store"
import { killOwnedChildren, reapOrphanedChildren } from "@/nocowboy/child-registry"
import { stopOwnedVerifiers } from "@/nocowboy/roadmap/audit"
import { backlogApproval } from "./backlog-approval-rpc"

ensureProcessMetadata("worker")

// A previous TUI may have died without running any handler (SIGKILL, freeze,
// power loss). Its detached children — verifiers, background commands, worktree
// runner groups — are the only processes left pointing at nothing. Reap them at
// boot; a live owner is never touched.
void reapOrphanedChildren().catch(() => {})

// nocowboy_change - fd probe (NOCOWBOY_FD_PROBE=1): descriptor boundaries in the server worker.
fdMark("server:boot")

// The server thread is where boot phases are measured, so it must honour the
// same log level as the process that spawned it. Relying on `isLocal` alone made
// `--log-level DEBUG` silently apply to the TUI thread only.
const requestedLogLevel = (() => {
  const index = process.argv.indexOf("--log-level")
  const value = (index >= 0 ? process.argv[index + 1] : undefined) ?? process.env.NOCOWBOY_LOG_LEVEL
  const level = value?.toUpperCase()
  if (level === "DEBUG" || level === "INFO" || level === "WARN" || level === "ERROR") return level as Log.Level
  return undefined
})()

await Log.init({
  print: process.argv.includes("--print-logs"),
  dev: Installation.isLocal(),
  level: requestedLogLevel ?? (Installation.isLocal() ? "DEBUG" : "INFO"),
})

Heap.start()

// The TUI worker is one NoCowboy instance: it owns the embedded server and every
// session in this process. Start the RSS monitor before any session can grow.

// Single flight: the guard fires at most once per cooldown, but a compaction can
// outlive that window and must not be started twice for the same session.
let pressureCompaction = false

/**
 * Server-side pressure relief.
 *
 * Compaction is what actually releases the prompt context — the largest block
 * this process holds after a long session. `idle` is the safe entry point: it
 * refuses a session whose last activity is inside the idle window, so a running
 * turn is never interrupted, and it is idempotent per session while in flight.
 * Targets are the sessions the TUI has focused/open, which is where the context
 * being retained actually lives; the registry also carries the directory the
 * instance must be re-entered through, since instances are not enumerable.
 */
async function compactViewedUnderPressure() {
  if (pressureCompaction) return
  const directory = Sessions.viewedDirectory()
  const sessions = Sessions.viewedSessions()
  if (!directory || sessions.length === 0) return
  pressureCompaction = true
  try {
    for (const id of sessions) {
      const result = await AppRuntime.runPromise(
        InstanceStore.Service.use((store) =>
          store.provide(
            { directory },
            SessionCompaction.Service.use((svc) => svc.idle({ sessionID: SessionID.make(id) })),
          ),
        ),
      )
      Log.Default.info("pressure idle compaction", { sessionID: id, result })
    }
  } catch (error) {
    Log.Default.warn("pressure idle compaction failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    pressureCompaction = false
  }
}

// ADR-013: no background memory watcher. Pressure is detected at the checkpoint
// that is about to allocate (MemoryAdmission in the prompt loop, guardHeavy in
// the task tool), and that same checkpoint runs relief. Compacting the viewed
// sessions is a relief hook here, not a timer: it rides whichever checkpoint
// fires, so an idle instance creates no interval at all.
MemoryBudget.registerRelief("viewed-session-compaction", compactViewedUnderPressure)
// The supervisor warns with SIGUSR1 (relief; SIGUSR2 is the TUI reload).
MemoryBudget.installPressureSignalHandler()
// Configure the admission ceiling without arming the periodic monitor: the
// ceiling must be known, the 15-second sampler is what we are removing.
void MemoryBudget.loadConfig().then((config) => MemoryBudget.configure(config))

process.on("unhandledRejection", (e) => {
  Log.Default.error("rejection", {
    e: e instanceof Error ? e.message : e,
  })
})

process.on("uncaughtException", (e) => {
  Log.Default.error("exception", {
    e: e instanceof Error ? e.message : e,
  })
})

// Subscribe to global events and forward them via RPC
GlobalBus.on("event", (event) => {
  fdMark("server:event:enter")
  Rpc.emit("global.event", event)
  fdMark("server:event:exit")
})

let server: Awaited<ReturnType<typeof Server.listen>> | undefined

export const rpc = {
  backlogApproval,
  async fetch(input: { url: string; method: string; headers: Record<string, string>; body?: string }) {
    fdMark("server:rpc-fetch:enter")
    const started = Date.now()
    const headers = { ...input.headers }
    const auth = ServerAuth.header()
    if (auth && !headers["authorization"] && !headers["Authorization"]) {
      headers["Authorization"] = auth
    }
    const request = new Request(input.url, {
      method: input.method,
      headers,
      body: input.body,
    })
    const response = await Server.Default().app.fetch(request)
    const body = await response.text()
    // Boot attribution: an RPC that blocks startup long enough to be felt is
    // named here. DEBUG-only; production logs stay unchanged.
    const duration = Date.now() - started
    if (duration >= 100) {
      Log.Default.debug("rpc.slow", {
        method: input.method,
        path: new URL(input.url).pathname,
        status: response.status,
        duration,
      })
    }
    fdMark("server:rpc-fetch:exit")
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body,
    }
  },
  snapshot: heapSnapshot,
  async server(input: { port: number; hostname: string; mdns?: boolean; cors?: string[]; allowInsecure?: boolean }) {
    if (server) await server.stop(true)
    server = await Server.listen(input)
    return { url: server.url.toString() }
  },
  async checkUpgrade(input: { directory: string }) {
    await InstanceRuntime.load({ directory: input.directory })
    await upgrade().catch(() => {})
  },
  async reload() {
    await AppRuntime.runPromise(
      Effect.gen(function* () {
        const cfg = yield* Config.Service
        yield* cfg.invalidate()
        yield* disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true })
      }),
    )
  },
  async relieve() {
    // Memory-pressure relief (SIGUSR1 from the harness watcher). Deliberately
    // NOT `reload`: disposing every instance under pressure is what killed the
    // TUI when the watcher reused the reload signal (2026-11-13).
    await MemoryBudget.relieve()
  },
  async shutdown() {
    Log.Default.info("worker shutting down")

    // Stop the detached groups this process owns BEFORE the instances are
    // disposed: session finalizers may be skipped on a hard exit, and a
    // detached verifier/runner group would outlive the app. Both calls are
    // bounded (SIGTERM, 2 s grace, SIGKILL) and never throw.
    await Promise.all([
      killOwnedChildren().catch(() => 0),
      stopOwnedVerifiers().catch(() => 0),
    ])

    // nocowboy_change - drain ingest before dispose so GlobalBus/remote stay live (T0.7)
    await Sessions.drainIngestForShutdown()
    await InstanceRuntime.disposeAllInstances()
    if (server) await server.stop(true)
    // exit naturally. Without this, the active onmessage handle keeps the
    // worker alive even after all async work is done.
    onmessage = null
  },
}

fdMark("server:ready")
Rpc.listen(rpc)
