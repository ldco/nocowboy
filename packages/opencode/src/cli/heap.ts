import path from "path"
import { writeHeapSnapshot } from "node:v8"
import { Flag } from "@nocowboy/core/flag/flag"
import { Global } from "@nocowboy/core/global"
import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "heap" })
const MINUTE = 60_000
const LIMIT = 2 * 1024 * 1024 * 1024

type Tick = () => void

let timer: Timer | undefined
const ticks = new Set<Tick>()
let lock = false
let armed = true

/**
 * One shared minute timer for every process-level observer that explicitly
 * subscribes (the debug heap snapshot). A second independent interval would be
 * one more timer to leak in a process that is already being killed for memory.
 *
 * Since ADR-013 the timer does not always run. The background memory watcher is
 * gone — memory is sampled at the checkpoint that is about to allocate
 * (`memory-guard.checkNow`), not on a clock. A process that subscribes nothing
 * and does not want heap snapshots creates no interval at all, which is the
 * baseline for "no polling".
 */
export function subscribe(tick: Tick): () => void {
  ticks.add(tick)
  ensureTimer()
  return () => {
    ticks.delete(tick)
    // Nobody left to serve: stop the timer instead of waking an idle process.
    if (ticks.size === 0 && !Flag.NOCOWBOY_AUTO_HEAP_SNAPSHOT) disarm()
  }
}

function ensureTimer() {
  if (timer) return
  if (ticks.size === 0 && !Flag.NOCOWBOY_AUTO_HEAP_SNAPSHOT) return
  timer = setInterval(() => {
    for (const tick of ticks) {
      try {
        tick()
      } catch (error) {
        log.warn("interval observer failed", { error: error instanceof Error ? error.message : String(error) })
      }
    }
    void snapshot()
  }, MINUTE)
  timer.unref?.()
}

function disarm() {
  if (timer) clearInterval(timer)
  timer = undefined
}

async function snapshot() {
  if (!Flag.NOCOWBOY_AUTO_HEAP_SNAPSHOT) return
  if (lock) return

  const stat = process.memoryUsage()
  if (stat.rss <= LIMIT) {
    armed = true
    return
  }
  if (!armed) return

  lock = true
  armed = false
  const file = path.join(
    Global.Path.log,
    `heap-${process.pid}-${new Date().toISOString().replace(/[:.]/g, "")}.heapsnapshot`,
  )
  log.warn("heap usage exceeded limit", {
    rss: stat.rss,
    heap: stat.heapUsed,
    file,
  })

  await Promise.resolve()
    .then(() => writeHeapSnapshot(file))
    .catch((err) => {
      log.error("failed to write heap snapshot", {
        error: err instanceof Error ? err.message : String(err),
        file,
      })
    })

  lock = false
}

/**
 * Starts the shared timer when the process actually wants it.
 *
 * Idempotent and cheap: with no subscribers and the snapshot flag off, this is
 * a no-op — the "no polling" baseline stated in ADR-013.
 */
export function start() {
  ensureTimer()
}

/** True while the shared interval is armed. Used by the no-polling test. */
export function running(): boolean {
  return timer !== undefined
}

/** Test seam: stops the shared timer and forgets every observer. */
export function stop() {
  disarm()
  ticks.clear()
}

export * as Heap from "./heap"
