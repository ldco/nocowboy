import type { Goal } from "../goal"
import { readRoadmap } from "./summary-read"
import { actionItems, currentStage } from "./items"

/**
 * Display info for a goal's live indicator: the current roadmap stage, the
 * done/total progress, and the actionable checklist. Undefined when the goal
 * is not a roadmap run or the roadmap cannot be read, so callers omit the
 * fields instead of guessing.
 */
export async function goalStage(
  root: string,
  goal: Goal,
): Promise<{ stage?: string; done: number; total: number; items: { id: string; status: string }[] } | undefined> {
  if (!goal.roadmap) return undefined
  const summary = await readRoadmap(root)
  if (!summary.hasFeatures) return undefined
  const stage = currentStage(summary)
  return { stage, done: summary.done, total: summary.total, items: actionItems(summary) }
}
