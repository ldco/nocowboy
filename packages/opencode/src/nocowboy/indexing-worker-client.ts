import type {
  IndexingConfigInput,
  IndexingTelemetryEvent,
  VectorStoreSearchResult,
} from "@nocowboy/indexing/engine"
import type { IndexingStatus } from "@nocowboy/indexing/status"
import { withTimeout } from "@/util/timeout"
import type { Event, Log, Message, Request, Result } from "./indexing-worker-protocol"
import type { IndexingWarning } from "./indexing-warning"
import { MemoryBudget } from "./budget"

declare global {
  const NOCOWBOY_INDEXING_WORKER_PATH: string
}

export namespace IndexingWorker {
  export type Hooks = {
    status(status: IndexingStatus): void
    telemetry(event: IndexingTelemetryEvent): void
    warning(warning: IndexingWarning): void
    log(event: Log): void
    /** An idle worker released its manager/database; a later search rehydrates it. */
    idle?(event: { key: string; released: boolean; reason: "idle"; idleMs: number; rssMb: number }): void
    failure(err: unknown): void
  }

  export type Driver = {
    init(input: IndexingConfigInput, baselineDirectory?: string): Promise<IndexingStatus>
    search(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]>
    dispose(): Promise<void>
    /** Drop idle caches on demand (memory pressure); keeps the entry usable. */
    trim?(): Promise<{ trimmed: number }>
  }

  export type Factory = (directory: string, root: string, hooks: Hooks) => Driver

  type Host = Driver & {
    use(hooks: Hooks): void
    event(message: Event): void
    fail(err: unknown): void
  }

  type Outgoing =
    | Omit<Extract<Request, { method: "init" }>, "id">
    | Omit<Extract<Request, { method: "search" }>, "id">
    | Omit<Extract<Request, { method: "dispose" }>, "id">
    | Omit<Extract<Request, { method: "trim" }>, "id">

  type Channel = {
    task: Worker
    pending: Map<number, { resolve(message: Result): void; reject(err: unknown): void }>
    hosts: Map<string, Host>
    id: number
    stopped: boolean
    relief?: () => void
  }

  const pool = new Map<string, Host>()
  let shared: Channel | undefined
  /** Last manual relief; prevents every retry from re-running caches/GC. */
  let reliefAt: number | undefined
  const RELIEF_COOLDOWN_MS = 30_000

  const channel = () => {
    if (shared && !shared.stopped) return shared

    const file =
      typeof NOCOWBOY_INDEXING_WORKER_PATH !== "undefined"
        ? NOCOWBOY_INDEXING_WORKER_PATH
        : new URL("./indexing-worker.ts", import.meta.url)
    const state: Channel = {
      task: new Worker(file, { ref: false }),
      pending: new Map(),
      hosts: new Map(),
      id: 0,
      stopped: false,
    }

    const fail = (err: unknown) => {
      if (state.stopped) return
      state.stopped = true
      for (const item of state.pending.values()) item.reject(err)
      state.pending.clear()
      for (const host of state.hosts.values()) host.fail(err)
      state.hosts.clear()
      pool.clear()
      state.relief?.()
      state.relief = undefined
      if (shared === state) shared = undefined
    }

    state.task.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data
      if (message.type === "event") {
        if (message.key) {
          state.hosts.get(message.key)?.event(message)
          return
        }
        for (const host of state.hosts.values()) host.event(message)
        return
      }

      const request = state.pending.get(message.id)
      if (!request) return
      state.pending.delete(message.id)
      if (message.ok) {
        request.resolve(message)
        return
      }
      request.reject(new Error(message.error))
    }
    state.task.onerror = (event) => fail(event.error ?? new Error(event.message))
    state.task.addEventListener("close", () => fail(new Error("Indexing worker exited.")))
    shared = state
    return state
  }

  const call = <T>(state: Channel, request: Outgoing, read: (message: Result) => T) => {
    if (state.stopped) return Promise.reject(new Error("Indexing worker is unavailable."))
    const id = state.id++
    const message: Request = { ...request, id }
    return new Promise<T>((resolve, reject) => {
      state.pending.set(id, {
        resolve(result) {
          try {
            resolve(read(result))
          } catch (err) {
            reject(err)
          }
        },
        reject,
      })
      state.task.postMessage(message)
    })
  }

  const worker = (directory: string, root: string, hooks: Hooks): Host => {
    const key = `${directory}\0${root}`
    const state = channel()
    let active = true
    let callbacks = hooks

    const host: Host = {
      use(next) {
        callbacks = next
        active = true
        state.hosts.set(key, host)
      },
      event(message) {
        if (!active) return
        if (message.event === "status") callbacks.status(message.data)
        if (message.event === "telemetry") callbacks.telemetry(message.data)
        if (message.event === "warning") callbacks.warning(message.data)
        if (message.event === "log") callbacks.log(message.data)
        if (message.event === "idle") callbacks.idle?.(message.data)
      },
      fail(err) {
        if (!active) return
        active = false
        callbacks.failure(err)
      },
      async init(config, baselineDirectory) {
        const budget = MemoryBudget.resolveIndexingMemory({
          maxRssMb: config.indexingMaxRssMb,
          minHeadroomMb: config.indexingMinHeadroomMb,
        })
        const options = {
          limitMb: budget.limitMb,
          minHeadroomMb: budget.minHeadroomMb,
          hint:
            "Existing index data is preserved. Next: close a session, raise indexing.maxRssMb, or disable indexing.",
        }
        const source = `code indexing (${directory})`
        let gate = MemoryBudget.guardHeavy(source, options)
        let relieved = false
        if (!gate.ok && (reliefAt === undefined || Date.now() - reliefAt >= RELIEF_COOLDOWN_MS)) {
          reliefAt = Date.now()
          await MemoryBudget.relieve()
          relieved = true
          gate = MemoryBudget.guardHeavy(source, options)
        }
        if (!gate.ok) {
          const reason =
            (gate.reason ?? "Memory budget exceeded; refusing to initialize indexing.") +
            (relieved ? " Idle caches were released before this check." : "")
          callbacks.warning({ code: "memory-budget", message: reason })
          throw new Error(reason)
        }
        active = true
        state.hosts.set(key, host)
        return call(
          state,
          {
            type: "request",
            key,
            method: "init",
            input: {
              directory,
              root,
              config,
              baselineDirectory,
            },
          },
          (message) => {
            if (message.ok && message.method === "init") return message.value
            throw new Error("Unexpected indexing worker init response.")
          },
        )
      },
      search(query, directoryPrefix) {
        return call(state, { type: "request", key, method: "search", input: { query, directoryPrefix } }, (message) => {
          if (message.ok && message.method === "search") return message.value
          throw new Error("Unexpected indexing worker search response.")
        })
      },
      trim() {
        // Trim applies to every manager, so it must not queue behind one project's
        // long init/search.
        return call(state, { type: "request", key: "*", method: "trim", input: undefined }, (message) => {
          if (message.ok && message.method === "trim") return message.value
          throw new Error("Unexpected indexing worker trim response.")
        })
      },
      async dispose() {
        if (!active || state.stopped) return
        active = false
        if (state.hosts.get(key) === host) state.hosts.delete(key)
        if (pool.get(key) === host) pool.delete(key)
        try {
          await withTimeout(
            call(state, { type: "request", key, method: "dispose", input: undefined }, (message) => {
              if (message.ok && message.method === "dispose") return message.value
              throw new Error("Unexpected indexing worker dispose response.")
            }),
            5000,
            "Indexing worker reset timed out",
          )
        } catch (err) {
          callbacks.failure(err)
        } finally {
          if (state.hosts.get(key) === host) state.hosts.delete(key)
          if (pool.get(key) === host) pool.delete(key)
        }
      },
    }
    state.hosts.set(key, host)
    return host
  }

  let factory: Factory | undefined

  export function create(directory: string, root: string, hooks: Hooks) {
    if (factory) return factory(directory, root, hooks)
    const key = `${directory}\0${root}`
    const existing = pool.get(key)
    if (existing) {
      existing.use(hooks)
      return existing
    }
    const next = worker(directory, root, hooks)
    const state = shared ?? channel()
    if (!state.relief) {
      state.relief = MemoryBudget.registerRelief("indexing-worker", async () => {
        if (state.stopped) return { trimmed: 0 }
        const entries = [...state.hosts.values()].filter((host) => host.trim)
        await Promise.all(entries.map((host) => host.trim!().catch(() => undefined)))
        return { trimmed: entries.length }
      })
    }
    pool.set(key, next)
    return next
  }

  /**
   * Terminate the shared worker and drop every host. Used by process shutdown
   * and by tests that need a fresh worker with a different idle policy.
   */
  export async function shutdown() {
    const state = shared
    shared = undefined
    pool.clear()
    if (!state) return
    state.stopped = true
    state.relief?.()
    state.relief = undefined
    for (const item of state.pending.values()) item.reject(new Error("Indexing worker stopped."))
    state.pending.clear()
    state.hosts.clear()
    await state.task.terminate()
  }

  export function override(next?: Factory) {
    factory = next
  }
}
