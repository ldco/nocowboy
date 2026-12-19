import type { FooterPatch, FooterState } from "./types"

export function mergeFooterState(prev: FooterState, next: FooterPatch): FooterState {
  const state: FooterState = {
    phase: next.phase ?? prev.phase,
    status: typeof next.status === "string" ? next.status : prev.status,
    queue: typeof next.queue === "number" ? Math.max(0, next.queue) : prev.queue,
    model: typeof next.model === "string" ? next.model : prev.model,
    duration: typeof next.duration === "string" ? next.duration : prev.duration,
    usage: typeof next.usage === "string" ? next.usage : prev.usage,
    first: typeof next.first === "boolean" ? next.first : prev.first,
    interrupt:
      typeof next.interrupt === "number" && Number.isFinite(next.interrupt)
        ? Math.max(0, Math.floor(next.interrupt))
        : prev.interrupt,
    exit:
      typeof next.exit === "number" && Number.isFinite(next.exit) ? Math.max(0, Math.floor(next.exit)) : prev.exit,
  }

  if (state.phase === "idle") {
    state.interrupt = 0
  }

  return state
}
