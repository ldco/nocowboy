import { hasRunnableVerify } from "@/nocowboy/roadmap/verify"
import type { RoadmapRow } from "./summary"

/** Unfinished dependencies of every blocked item. */
export function blockedUnmetOf(blocked: string[], byId: Map<string, RoadmapRow>, done: Set<string>) {
  const unmet: Record<string, string[]> = {}
  for (const id of blocked) unmet[id] = (byId.get(id)?.deps ?? []).filter((dep) => !done.has(dep))
  return unmet
}

/**
 * Every normalized status and every recorded note, not only the blocked ones:
 * `abandoned`/`cancelled`/`removed` are terminal too, and a claim whose row
 * carries one of them must release its slot.
 */
export function statusNotesOf(rows: RoadmapRow[]) {
  const statuses: Record<string, string> = {}
  const notes: Record<string, string> = {}
  for (const row of rows) {
    if (typeof row.status === "string") statuses[row.id] = row.status
    const note = row.note?.trim()
    if (note) notes[row.id] = note
  }
  return { statuses, notes }
}

export function dependenciesOf(rows: RoadmapRow[]) {
  const dependencies: Record<string, string[]> = {}
  for (const row of rows) if (row.deps.length > 0) dependencies[row.id] = [...row.deps]
  return dependencies
}

/**
 * The ready frontier that actually unblocks the blocked set: walk each blocked
 * item's unfinished dependencies until a startable item is found.
 */
export function unblockOf(input: {
  rows: RoadmapRow[]
  blocked: string[]
  ready: Set<string>
  done: Set<string>
  byId: Map<string, RoadmapRow>
}): string[] {
  const unblock = new Set<string>()
  const seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    for (const dep of input.byId.get(id)?.deps ?? []) {
      if (input.done.has(dep)) continue
      if (input.ready.has(dep)) unblock.add(dep)
      else visit(dep)
    }
  }
  for (const id of input.blocked) visit(id)
  return input.rows.map((row) => row.id).filter((id) => unblock.has(id))
}

export function rawByIdOf(features: unknown[]): Map<string, unknown> {
  const rawById = new Map<string, unknown>()
  for (const feature of features) {
    if (feature && typeof feature === "object" && typeof (feature as { id?: unknown }).id === "string") {
      rawById.set((feature as { id: string }).id, feature)
    }
  }
  return rawById
}

/**
 * Computed from the raw feature rows: `RoadmapRow` keeps only scheduling facts,
 * and a feature with no runnable proof cannot merge (ADR-025). Only STARTABLE
 * work is listed: a done/blocked/merged row is not a claim candidate, so it
 * must not be reported as work a human owes proof for.
 */
export function unverifiableOf(input: {
  rows: RoadmapRow[]
  rawById: Map<string, unknown>
  runnable: (row: RoadmapRow) => boolean
}): string[] {
  return input.rows
    .filter(input.runnable)
    .filter((row) => !hasRunnableVerify(input.rawById.get(row.id)))
    .map((row) => row.id)
}
