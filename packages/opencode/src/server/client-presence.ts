import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "server.client-presence" })

const DEFAULT_GRACE_MS = 10_000

export type IdleEvent = {
  /** The project (instance directory) whose last window closed; undefined if unknown. */
  project: string | undefined
  /** The window id that closed, when the client sent one — for logs only. */
  client: string | undefined
  /** No client of any kind is connected any more. */
  allClientsGone: boolean
}

type Listener = (event: IdleEvent) => void
type ActivityListener = (event: { project: string | undefined; client: string | undefined; count: number }) => void

/**
 * Open event streams per project (`""` is a connection without a directory).
 *
 * Keying by project, not by client, is the rule the product needs: a run may
 * continue while a window of ITS project is open, because that window can show
 * the session and the roadmap. It must stop when the project itself has no
 * window left — even if other projects' windows are still open.
 */
const connections = new Map<string, number>()
const lastClient = new Map<string, string | undefined>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<Listener>()
const activityListeners = new Set<ActivityListener>()

function graceMs() {
  const value = Number(process.env.NOCOWBOY_CLIENT_GRACE_MS ?? DEFAULT_GRACE_MS)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_GRACE_MS
}

function projectName(key: string): string | undefined {
  return key === "" ? undefined : key
}

/**
 * Live UI subscriptions of this server process, tracked per project.
 *
 * The daemon is shared by every `nocowboy` window, but project work is not
 * shared: a run belongs to the project window(s) that can watch it. Every TUI
 * request carries the project directory (`x-kilo-directory`, added by the SDK)
 * and a stable window id (`x-nocowboy-client`).
 *
 * Event streams are the proof of life: a crashed terminal closes the socket,
 * and `Stream.ensuring` always runs in the server. When a project's last stream
 * closes, the server stops that project's runs; other projects are untouched.
 * A connection that carries no directory keeps presence alive but only an
 * all-clients-gone sweep may stop unowned work.
 */
export namespace ClientPresence {
  /** Number of open event streams, across all projects. */
  export function count(): number {
    let total = 0
    for (const value of connections.values()) total += value
    return total
  }

  /** Number of open event streams for one project. */
  export function countOf(project: string | undefined): number {
    return connections.get(project ?? "") ?? 0
  }

  /** Whether at least one UI is watching right now. */
  export function present(): boolean {
    return connections.size > 0
  }

  /**
   * Track one event-stream subscription for `project`. The returned release
   * must run when the stream ends (including on client disconnect): pass it to
   * `Stream.ensuring`.
   */
  export function attach(project?: string, client?: string): () => void {
    const key = project ?? ""
    connections.set(key, (connections.get(key) ?? 0) + 1)
    if (client) lastClient.set(key, client)
    const pending = timers.get(key)
    if (pending !== undefined) {
      clearTimeout(pending)
      timers.delete(key)
    }
    for (const listener of [...activityListeners]) {
      try {
        listener({ project: projectName(key), client, count: count() })
      } catch (err) {
        log.warn("client-presence activity listener failed", { err })
      }
    }
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = Math.max(0, (connections.get(key) ?? 1) - 1)
      if (remaining > 0) {
        connections.set(key, remaining)
        return
      }
      connections.delete(key)
      if (timers.has(key)) clearTimeout(timers.get(key))
      const grace = graceMs()
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          if (connections.has(key)) return
          // Pending timers of other projects mean those windows are still
          // inside their grace period: this is not yet an all-clients-gone
          // event, or a reconnect of the other window would have its work
          // stopped before its own grace expired.
          const event: IdleEvent = {
            project: projectName(key),
            client: lastClient.get(key),
            allClientsGone: connections.size === 0 && timers.size === 0,
          }
          lastClient.delete(key)
          log.info("project window closed", { ...event, graceMs: grace })
          for (const listener of [...listeners]) {
            try {
              listener(event)
            } catch (err) {
              log.warn("client-presence listener failed", { err })
            }
          }
        }, grace),
      )
      timers.get(key)?.unref?.()
    }
  }

  /** Run `listener` when a project's last window has been gone for the grace period. */
  export function onIdle(listener: Listener): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /**
   * Run `listener` whenever a client attaches. The daemon uses this to keep its
   * registry entry marked as in-use, so a concurrent start's sweep preserves it.
   */
  export function onActivity(listener: ActivityListener): () => void {
    activityListeners.add(listener)
    return () => {
      activityListeners.delete(listener)
    }
  }

  /** Test hook: forget connections, timers and listeners. */
  export function reset(): void {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    connections.clear()
    lastClient.clear()
    listeners.clear()
    activityListeners.clear()
  }
}
