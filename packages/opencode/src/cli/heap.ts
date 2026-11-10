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
 * One shared minute timer for every process-level observer (the heap snapshot
 * guard and the memory guard). A second independent interval for the same
 * `process.memoryUsage()` reading would be one more timer to leak in a process
 * that is already being killed for memory.
 *
 * The timer always runs — it is one syscall per minute. Only the expensive
 * action (writing a heap snapshot) stays behind its flag.
 */
export function subscribe(tick: Tick): () => void {
  ticks.add(tick)
  ensureTimer()
  return () => {
    ticks.delete(tick)
  }
}

function ensureTimer() {
  if (timer) return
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

/** Starts the shared timer. Idempotent. */
export function start() {
  ensureTimer()
}

/** Test seam: stops the shared timer and forgets every observer. */
export function stop() {
  if (timer) clearInterval(timer)
  timer = undefined
  ticks.clear()
}

export * as Heap from "./heap"
