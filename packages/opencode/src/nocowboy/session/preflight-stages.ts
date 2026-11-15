/**
 * Who works on an item NOW, read from its durable pipeline stage.
 *
 * The roadmap status is not enough: `in_review` covers three different actors —
 * a reviewer that has not answered yet, an approved item whose merge is queued
 * or in flight, and an item whose merge the stack verifier refused (the
 * pipeline turns that into `rejected`, because it needs its WORKER again).
 * Reading the status alone made a restarted run tell the conductor to "resume
 * that reviewer" on an already-approved item, so a second reviewer ran on
 * finished work while the broken item never moved (PM4 `ui-02`, 2026-11-15).
 */
import { readPipelineState, type ItemStage } from "../roadmap/item-pipeline"

/** What one item's durable stage says beyond its roadmap status. */
export interface ItemStageNote {
  stage: ItemStage
  /** The finding the agent to resume must act on (one line). */
  finding?: string
  /** The recorded task id of the agent to resume (the SAME worker). */
  taskID?: string
}

export type PreflightStages = Readonly<Record<string, ItemStageNote>>

/**
 * The first two non-empty lines of a finding: enough to name the check AND the
 * reason (a verifier prints `FAIL <id>` then the failing assertion), far short
 * of a log. A preflight is read on every resume.
 */
function headline(text: string): string | undefined {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 2)
  return lines.length > 0 ? lines.join(" — ") : undefined
}

/** The durable stage of every id that has one; a missing state is "unknown". */
export function readStageNotes(root: string, ids: readonly string[]): PreflightStages {
  const notes: Record<string, ItemStageNote> = {}
  for (const id of ids) {
    const state = readPipelineState(root, id)
    if (!state) continue
    const finding = headline(state.findings[0] ?? "")
    notes[id] = {
      stage: state.stage,
      ...(finding ? { finding } : {}),
      ...(state.workerTaskID ? { taskID: state.workerTaskID } : {}),
    }
  }
  return notes
}

/** Whether the durable stage says the item waits for its WORKER, not a reviewer. */
export function waitsForWorker(note: ItemStageNote | undefined): boolean {
  return note?.stage === "rejected"
}

/** The qualifier a state line adds beyond the roadmap status. */
export function stageSuffix(note: ItemStageNote | undefined): string {
  if (note?.stage === "merging") return " (approved; merge queued or in flight)"
  if (note?.stage === "rejected") return " (approved but NOT merged — needs its worker)"
  return ""
}

/** The ids among `inReview` whose next actor is the worker, not the reviewer. */
export function splitInReview(
  inReview: readonly string[],
  stages: PreflightStages | undefined,
): { reviewing: string[]; needsWorker: string[] } {
  const reviewing: string[] = []
  const needsWorker: string[] = []
  for (const id of inReview) (waitsForWorker(stages?.[id]) ? needsWorker : reviewing).push(id)
  return { reviewing, needsWorker }
}
