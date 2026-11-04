import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "daemon.watchdog" })

/**
 * Idle watchdog for the shared `nocowboy serve` daemon.
 *
 * A daemon outlives the TUI that started it (that is the point), but nothing
 * used to end it: 17 daemons were alive on 2026-11-04. This watchdog is the
 * last line of the bounded lifecycle: when no client is attached and no work is
 * in flight for `daemon.idleTimeoutMinutes`, it runs the normal shutdown path.
 *
 * The clock is injectable so the grace period is testable without sleeping.
 */
export namespace DaemonWatchdog {
  export const DEFAULT_IDLE_MINUTES = 10
  export const MINUTE_MS = 60_000

  /** Config value → milliseconds. Unset/invalid = 10 minutes, 0 = disabled. */
  export function timeoutMs(minutes?: number): number {
    if (minutes === undefined) return DEFAULT_IDLE_MINUTES * MINUTE_MS
    if (!Number.isFinite(minutes) || minutes < 0) return DEFAULT_IDLE_MINUTES * MINUTE_MS
    return minutes * MINUTE_MS
  }

  export type Clock = {
    setTimeout(callback: () => void, ms: number): unknown
    clearTimeout(handle: unknown): void
  }

  export const realClock: Clock = {
    setTimeout(callback, ms) {
      const handle = setTimeout(callback, ms)
      // The daemon must not be held open by its own watchdog.
      handle.unref?.()
      return handle
    },
    clearTimeout(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
  }

  export type Input = {
    /** 0 disables the watchdog. */
    timeoutMs: number
    /** A UI is connected. */
    present: () => boolean
    /** Work is in flight (LiveRuns, background processes). */
    busy: () => boolean
    /** The existing serve shutdown path. */
    shutdown: () => void | Promise<void>
    clock?: Clock
    onError?: (err: unknown) => void
  }

  export type Watchdog = {
    /** A client attached: restart the countdown. */
    activity(): void
    /** A client left: start the countdown. */
    idle(): void
    /** Stop permanently (test hook / after shutdown). */
    stop(): void
    /** Whether a countdown is pending. */
    armed(): boolean
    /** Exposed for tests with a fake clock. */
    check(): void
  }

  export function create(input: Input): Watchdog {
    const clock = input.clock ?? realClock
    let handle: unknown
    let stopped = false

    function clear() {
      if (handle === undefined) return
      clock.clearTimeout(handle)
      handle = undefined
    }

    function arm() {
      clear()
      if (stopped || input.timeoutMs <= 0) return
      handle = clock.setTimeout(check, input.timeoutMs)
    }

    function check() {
      handle = undefined
      if (stopped) return
      // A connected client means the countdown must not run at all: the next
      // `activity`/`idle` transition will restart it. In-flight work has no
      // event of its own, so poll again after another full idle period.
      if (input.present()) return
      if (input.busy()) {
        arm()
        return
      }
      stopped = true
      log.info("idle daemon shutting down", { idleTimeoutMs: input.timeoutMs })
      try {
        Promise.resolve(input.shutdown()).catch((err) => {
          log.warn("idle shutdown failed", { err })
          input.onError?.(err)
        })
      } catch (err) {
        log.warn("idle shutdown failed", { err })
        input.onError?.(err)
      }
    }

    return {
      activity() {
        // A client is connected: suppress the countdown.
        clear()
      },
      idle: arm,
      stop() {
        stopped = true
        clear()
      },
      armed: () => handle !== undefined,
      check,
    }
  }
}
