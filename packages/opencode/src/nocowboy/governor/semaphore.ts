// FIFO async semaphore with wait accounting.
//
// Raising parallelism must not become thrashing. Every heavy command asks this
// semaphore for a slot; the K-th and later callers wait in a queue instead of
// spawning a twentieth `bun test`. The wait is not silent: the semaphore records
// how long each caller waited, which command it was and which item it belonged
// to, so the run report can prove that a wider run spent its time waiting for a
// slot rather than burning CPU.
//
// No timers are involved: a release drains the queue synchronously, so there is
// nothing to leak and no scheduling race in tests.

export class GovernorAbortError extends Error {
  constructor(message = "resource governor acquisition aborted") {
    super(message)
    this.name = "GovernorAbortError"
  }
}

interface SemaphoreWaitSample {
  /** Stable order: the sequence number of the granted wait (1-based). */
  sequence: number
  label: string
  item?: string
  waitMs: number
  at: number
}

interface SemaphoreQueueEntry {
  label: string
  item?: string
  waitingMs: number
}

export interface SemaphoreStats {
  limit: number
  active: number
  queued: number
  /** Total time spent waiting for a slot by granted callers. */
  totalWaitMs: number
  /** Granted callers that actually had to wait. */
  waitedCalls: number
  longestWaitMs: number
  queue: SemaphoreQueueEntry[]
  /** Most recent granted waits, newest last; capped to bound the status payload. */
  waits: SemaphoreWaitSample[]
}

interface AcquireOptions {
  label?: string
  item?: string
  signal?: AbortSignal
  /** Called once when the caller is actually enqueued (not when granted at once). */
  onQueued?: () => void
}

interface SemaphorePermit {
  /** Milliseconds spent queued before the slot was granted. */
  readonly waitMs: number
  release(): void
}

export interface Semaphore {
  acquire(options?: AcquireOptions): Promise<SemaphorePermit>
  stats(): SemaphoreStats
  /** Apply a new limit; a lower cap takes effect as running permits finish. */
  setLimit(limit: number): void
}

const MAX_WAIT_SAMPLES = 50

interface Waiter {
  resolve: (permit: SemaphorePermit) => void
  reject: (error: unknown) => void
  queuedAt: number
  label: string
  item?: string
  signal?: AbortSignal
  onAbort?: () => void
}

/** Create a semaphore admitting at most `limit` holders at once. */
export function createSemaphore(
  limit: number,
  options: { now?: () => number } = {},
): Semaphore {
  const now = options.now ?? Date.now
  let cap = Math.max(1, Math.floor(limit))
  let active = 0
  let totalWaitMs = 0
  let waitedCalls = 0
  let longestWaitMs = 0
  let sequence = 0
  const queue: Waiter[] = []
  const waits: SemaphoreWaitSample[] = []

  const detach = (waiter: Waiter) => {
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort)
  }

  function permit(waitMs: number): SemaphorePermit {
    let released = false
    return {
      waitMs,
      release: () => {
        if (released) return
        released = true
        active = Math.max(0, active - 1)
        drain()
      },
    }
  }

  function drain(): void {
    while (active < cap) {
      const waiter = queue.shift()
      if (!waiter) break
      detach(waiter)
      const waitMs = Math.max(0, now() - waiter.queuedAt)
      active += 1
      if (waitMs > 0) {
        totalWaitMs += waitMs
        waitedCalls += 1
        longestWaitMs = Math.max(longestWaitMs, waitMs)
        sequence += 1
        waits.push({ sequence, label: waiter.label, ...(waiter.item ? { item: waiter.item } : {}), waitMs, at: now() })
        if (waits.length > MAX_WAIT_SAMPLES) waits.shift()
      }
      waiter.resolve(permit(waitMs))
    }
  }

  return {
    acquire: (acquireOptions = {}) => {
      const { signal } = acquireOptions
      if (signal?.aborted) return Promise.reject(new GovernorAbortError())
      return new Promise<SemaphorePermit>((resolve, reject) => {
        const waiter: Waiter = {
          resolve,
          reject,
          queuedAt: now(),
          label: acquireOptions.label ?? "command",
          ...(acquireOptions.item ? { item: acquireOptions.item } : {}),
        }
        if (signal) {
          const onAbort = () => {
            signal.removeEventListener("abort", onAbort)
            const index = queue.indexOf(waiter)
            if (index >= 0) queue.splice(index, 1)
            reject(new GovernorAbortError())
          }
          waiter.signal = signal
          waiter.onAbort = onAbort
          signal.addEventListener("abort", onAbort, { once: true })
        }
        queue.push(waiter)
        drain()
        // The caller is still queued after the drain: report the real wait.
        if (queue.includes(waiter)) acquireOptions.onQueued?.()
      })
    },
    stats: () => {
      const at = now()
      return {
        limit: cap,
        active,
        queued: queue.length,
        totalWaitMs,
        waitedCalls,
        longestWaitMs,
        queue: queue.map((waiter) => ({
          label: waiter.label,
          ...(waiter.item ? { item: waiter.item } : {}),
          waitingMs: Math.max(0, at - waiter.queuedAt),
        })),
        waits: waits.map((sample) => ({ ...sample })),
      }
    },
    setLimit: (next) => {
      cap = Math.max(1, Math.floor(next))
      drain()
    },
  }
}
