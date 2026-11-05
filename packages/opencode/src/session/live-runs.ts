import { Effect } from "effect"
import * as Log from "@nocowboy/core/util/log"
import { InstanceRef } from "@/effect/instance-ref"
import { capture, type InstanceContext } from "@/nocowboy/instance"
import { ClientId } from "@/server/client-id"

const log = Log.create({ service: "session.live-runs" })

/**
 * The in-flight session runners of this process, keyed by session.
 *
 * `SessionRunState` keeps its runners in per-directory instance state: a
 * request that starts a prompt, a subagent it spawns and a cancellation that
 * wants to stop both do not share a map. This registry is the one process-wide
 * view, and it carries the instance context captured at registration so a
 * cancellation can run outside the request that created the run.
 *
 * It exists because a run fiber can outlive the HTTP request that started it:
 * when the terminal dies the request is gone, but the fiber is not. Without
 * this map the only way to find the fiber is to re-load every project
 * instance, which is both expensive and racy.
 */
type Entry = {
  /** The instance the runner belongs to; `undefined` when it could not be captured. */
  readonly ctx: InstanceContext | undefined
  /** The project the run belongs to; `undefined` for CLI/headless work. */
  readonly project: string | undefined
  /** The window that started the run; `undefined` for CLI/headless work. */
  readonly client: string | undefined
  readonly cancel: Effect.Effect<void>
}

const entries = new Map<string, Entry>()

/** Remember the cancel handle of a runner that is now busy. */
export function register(sessionID: string, cancel: Effect.Effect<void>, project?: string): void {
  const ctx = capture()
  entries.set(sessionID, { ctx, project: project ?? ctx?.directory, client: ClientId.capture(), cancel })
}

/** Forget a runner that reached idle (or whose instance was disposed). */
export function unregister(sessionID: string): void {
  entries.delete(sessionID)
}

/** Session ids with a runner currently registered. */
export function list(): string[] {
  return [...entries.keys()]
}

/**
 * Interrupt registered runners, optionally only those owned by one window.
 *
 * Matching entries are removed from the map before cancelling, so a run that
 * is already finishing cannot be cancelled twice and a new run started during
 * the sweep is not caught by it. Runs owned by other windows stay registered.
 */
export async function cancelAll(project?: string): Promise<string[]> {
  const pending = [...entries].filter(([, entry]) => project === undefined || entry.project === project)
  for (const [sessionID] of pending) entries.delete(sessionID)
  if (pending.length === 0) return []
  const { AppRuntime } = await import("@/effect/app-runtime")
  const cancelled: string[] = []
  for (const [sessionID, entry] of pending) {
    try {
      const cancel = entry.ctx ? entry.cancel.pipe(Effect.provideService(InstanceRef, entry.ctx)) : entry.cancel
      await AppRuntime.runPromise(cancel)
      cancelled.push(sessionID)
    } catch (err) {
      log.warn("failed to cancel a run", { sessionID, err })
    }
  }
  return cancelled
}

/** Test hook: forget every registered run without cancelling it. */
export function reset(): void {
  entries.clear()
}

export * as LiveRuns from "./live-runs"
