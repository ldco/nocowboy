// NC-1: лимит свежих диспатчей субагентов для автономных goal-сессий.
//
// Roadmap-режим уже ограничен программно: MAX_REVIEW_CYCLES = 2 в
// item-pipeline.ts, и после двух отказов ревьюером пункт останавливается.
// В prompt/autopilot-режиме такого лимита не было: агент сам решал
// «диспатчить независимого ревьюера» и мог крутить цикл worker → reviewer
// без предела, пока внешний таймаут не убьёт прогон.
//
// Здесь тот же бюджет для автономной цели (goal.auto === true и не roadmap):
// не более MAX_FRESH_SUBAGENTS свежих (не resume) субагентов с одной
// родительской сессии. Дальше — терминальный результат с текстом остановки,
// чтобы агент завершился с тем, что есть, вместо нового диспатча.

export const MAX_FRESH_SUBAGENTS = 3

const freshDispatchesByParent = new Map<string, number>()

export type FreshSubagentVerdict =
  | { allowed: true; used: number }
  | { allowed: false; used: number; max: number }

/**
 * Consume one fresh-subagent slot for a parent session. In-memory by design:
 * one autonomous run lives in one process; a restart starts a new budget,
 * which is correct because a restarted run must be able to work again.
 */
export function consumeFreshSubagent(parentSessionId: string): FreshSubagentVerdict {
  const used = (freshDispatchesByParent.get(parentSessionId) ?? 0) + 1
  if (used > MAX_FRESH_SUBAGENTS) {
    return { allowed: false, used: used - 1, max: MAX_FRESH_SUBAGENTS }
  }
  freshDispatchesByParent.set(parentSessionId, used)
  return { allowed: true, used }
}

/**
 * Reset the budget for a parent session (tests, fresh goal runs). Returns the
 * number of dispatches the session had consumed.
 */
export function resetFreshSubagentBudget(parentSessionId: string): number {
  const prev = freshDispatchesByParent.get(parentSessionId) ?? 0
  freshDispatchesByParent.delete(parentSessionId)
  return prev
}

export const FRESH_SUBAGENT_STOP_TEXT = (max: number): string =>
  [
    `Subagent dispatch budget exhausted (${max}/${max}) for this goal.`,
    "Stop dispatching fresh subagents (worker/reviewer/...) for this task.",
    "Finish with the results you already have: apply the current findings directly,",
    "state what remains open, and deliver your final answer now.",
    "Do not call task again for a fresh subagent in this run.",
  ].join(" ")

/** Shape of a refused task result, kept local to avoid a dependency on the tool. */
export interface FreshSubagentRefusal {
  title: string
  metadata: Record<string, unknown>
  output: string
}

/**
 * NC-1 gate: when a fresh (not resumed) subagent would be spawned from an
 * autonomous goal, consume one slot of the parent session's budget and, when
 * the budget is exhausted, return a terminal result that tells the agent to
 * finish with the results at hand. Roadmap goals are ignored by the caller:
 * the deterministic pipeline budget (MAX_REVIEW_CYCLES) already covers them.
 * Returns undefined when the spawn may proceed.
 */
export function freshSubagentGate(opts: {
  title: string
  parentSessionId: string
}): FreshSubagentRefusal | undefined {
  const budget = consumeFreshSubagent(opts.parentSessionId)
  if (budget.allowed) return undefined
  return {
    title: opts.title,
    metadata: { parentSessionId: opts.parentSessionId, freshDispatches: budget.used },
    output: FRESH_SUBAGENT_STOP_TEXT(budget.max),
  }
}
