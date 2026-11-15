// Which statuses end a slot.
//
// One table for both halves of the pool: `planSlots` releases a claim, and the
// admission selector must not count a claim that this very step is about to
// release (otherwise a merged item keeps its slot for one more step and the
// pool stalls with idle slots — PM4: width 8, five claims, three idle).
//
// `merged` is an outcome but not `done`: completion-audit still owns the
// promotion, and the slot is free the moment the code is in the trunk.

import { normalizeStatus } from "./status"

export type SlotOutcome =
  | "merged"
  | "done"
  | "blocked"
  | "abandoned"
  | "removed"
  | "cancelled"

const OUTCOMES: ReadonlyMap<string, SlotOutcome> = new Map([
  ["merged", "merged"],
  ["done", "done"],
  ["blocked", "blocked"],
  ["abandoned", "abandoned"],
  ["removed", "removed"],
  ["cancelled", "cancelled"],
])

/** The release outcome for a status, or undefined while the item still holds a slot. */
export function outcomeOf(status: unknown): SlotOutcome | undefined {
  const normalized = normalizeStatus(status)
  if (!normalized) return undefined
  return OUTCOMES.get(normalized)
}

/** True when this status already ends (or is about to end) the item's claim. */
export function releasesSlot(status: unknown): boolean {
  return outcomeOf(status) !== undefined
}

/** Runtime guard for a persisted release record. */
export function isSlotOutcome(value: unknown): value is SlotOutcome {
  return typeof value === "string" && OUTCOMES.has(value)
}
