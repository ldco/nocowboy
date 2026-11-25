// Which roadmap items a run may start, and which may run in parallel.
//
// This is the admission half of the conductor: pure functions over a roadmap
// summary, no clock and no I/O. It lives outside `session/autopilot.ts` because
// the selection rules (rework first, blocked work gates the queue, the declared
// touch map decides a parallel window) are a body of policy, not session state.
//
// `batch` answers "which items may start now, and which of them may share a
// window". The slot pool asks a different question (see `pool-admission.ts`):
// "may this next ready item join what is already running?".

import { buildTouchMap, type TouchMap } from "@/nocowboy/roadmap/touch-map"
import type { Autopilot } from "@/nocowboy/session/autopilot"

type Summary = Autopilot.RoadmapSummary

/** The startable frontier after the eligibility filter, and its fallback item. */
interface Frontier {
  /**
   * The summary the touch map must see: `unverifiable` items are removed from
   * `ready`/`unblock`, because a feature with no runnable proof cannot merge
   * (ADR-025) and a window built over it would defer real work for nothing.
   */
  eligible: Summary
  /** Startable ids in roadmap order (rework leads; blocked work gates). */
  candidates: string[]
  /** One actionable item, used only when nothing is ready (never wedge). */
  fallback: string[]
  /** The queue is held by an unresolved blocker: admit nothing. */
  gated: boolean
}

/**
 * The items a run may start right now, in roadmap order.
 *
 * Width is a cap, not a promise: a roadmap where every item depends on the
 * previous one has exactly one ready item, and the harness must say so instead
 * of provisioning worktrees whose prerequisites are not done. When nothing is
 * ready (an unfinished prerequisite that is blocked or abandoned, a dependency
 * id that does not exist, or a cycle) the fallback is ONE item so the run never
 * wedges — a cycle is a roadmap bug, not a reason to stop, and never a reason
 * to dispatch four doomed worktrees.
 */
export function frontier(summary: Summary): Frontier {
  // Two kinds of row never start: one with no runnable proof (ADR-025), and one
  // the roadmap marks `executable: false` — a registry/epic or a decision
  // ticket. Both are removed from `ready`/`unblock` before the touch map sees
  // them, so a window is never built over work that cannot be implemented.
  const ineligible = new Set([...(summary.unverifiable ?? []), ...(summary.notExecutable ?? [])])
  const eligible: Summary =
    ineligible.size === 0
      ? summary
      : {
          ...summary,
          ready: summary.ready.filter((id) => !ineligible.has(id)),
          unblock: summary.unblock.filter((id) => !ineligible.has(id)),
        }
  const rework = (summary.rework ?? []).filter((id) => !ineligible.has(id))
  const fallback = summary.actionable.filter((id) => !ineligible.has(id)).slice(0, 1)
  // Blocked work gates the queue: start only the ready dependencies that
  // unblock it, never unrelated planned work. A blocked item with no
  // unfinished dependency needs a decision, not a worker.
  if (summary.blocked.length > 0) {
    if (eligible.unblock.length > 0) return { eligible, candidates: eligible.unblock, fallback, gated: false }
    // ADR-024: when every remaining blocker is escalated, a human owes the
    // next move and the machine frontier must keep moving — otherwise one
    // human-blocked item stops the whole roadmap.
    const escalated = new Set(summary.escalated ?? [])
    if (!summary.blocked.every((id) => escalated.has(id))) return { eligible, candidates: [], fallback, gated: true }
    return {
      eligible,
      candidates: [...rework, ...eligible.ready.filter((id) => !rework.includes(id))],
      fallback,
      gated: false,
    }
  }
  // Rework leads: a failed completion-audit is a regression in the trunk, and
  // it must not wait behind fresh planned items.
  return {
    eligible,
    candidates: rework.length > 0 ? [...rework, ...eligible.ready.filter((id) => !rework.includes(id))] : eligible.ready,
    fallback,
    gated: false,
  }
}

/**
 * The items a run may start right now, in roadmap order, at most `width`.
 *
 * `width` is already clamped by the caller (`Autopilot.batchWidth`): this module
 * does not depend on the session module at runtime.
 */
export function batch(summary: Summary, width: number): string[] {
  const { eligible, candidates, fallback } = frontier(summary)
  if (candidates.length === 0) return fallback
  return firstWindow(candidates, touchMap(eligible, width), width)
}

/**
 * The touch map of the candidates a run may start, or undefined when no item
 * declares a zone. This is the batch-selection half of the precheck: declared
 * files/subsystems are compared before any worktree is provisioned.
 */
export function touchMap(summary: Summary, width: number): TouchMap | undefined {
  const candidates = summary.blocked.length > 0 ? summary.unblock : summary.ready
  if (candidates.length === 0) return undefined
  const zones = summary.zones
  if (!zones) return undefined
  const items = candidates.map((id) => ({
    id,
    declared: zones[id] ?? [],
    dependsOn: summary.dependencies?.[id] ?? [],
  }))
  if (items.every((item) => item.declared.length === 0)) return undefined
  return buildTouchMap({ items, width })
}

/**
 * The first parallel window: candidates that do not touch the same declared
 * zone. An overlapping second item is deferred to a later batch instead of
 * being provisioned next to the first.
 */
function firstWindow(candidates: string[], map: TouchMap | undefined, width: number): string[] {
  if (!map) return candidates.slice(0, width)
  return map.windows[0] ?? []
}
