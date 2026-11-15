// Which ready items fill the pool's free slots.
//
// ADR-021 says the pool always refills to the width. The admission source used
// to be `Autopilot.batch`, which returns only the FIRST non-overlapping window:
// a correct window is not a full pool, so PM4 ran with width 8, five claims and
// three idle slots while seven items were ready.
//
// The pool asks a different question than the window does:
//   - the window: "what is the largest set that may run together?"
//   - the pool:   "may this next ready item join what is ALREADY running?"
//
// This module answers the second with a deterministic greedy pass: roadmap
// order, skip an item that conflicts with an active claim or with an item
// already picked in this step, stop at the free-slot count. Pure: no clock, no
// I/O, so the same facts always produce the same admission.

/** Pairwise conflicts as produced by `conflictSet` (both directions). */
export type ConflictMap = Readonly<Record<string, readonly string[]>>

export interface AdmissionInput {
  /** Ready items in roadmap order, already filtered by the batch selector. */
  ready: readonly string[]
  /** Ids that already hold a slot (durable claims plus adopted work). */
  active: readonly string[]
  /** The pool width; only `width - active` slots may be filled. */
  width: number
  /** Conflicts per id; an absent id conflicts with nothing. */
  conflicts: ConflictMap
}

/**
 * The ids to claim this step, in roadmap order.
 *
 * `active` is a set, not a count: an id claimed twice must not consume two
 * slots, and an active id is never picked again.
 */
export function selectAdmission(input: AdmissionInput): string[] {
  const taken = new Set(input.active)
  const free = Math.max(0, Math.floor(input.width) - taken.size)
  if (free === 0) return []
  // Symmetric by construction: a caller's one-directional pair must not let the
  // second half slip in just because the first half was picked.
  const peers = new Map<string, Set<string>>()
  const link = (id: string, peer: string) => {
    const set = peers.get(id) ?? new Set<string>()
    set.add(peer)
    peers.set(id, set)
  }
  for (const [id, list] of Object.entries(input.conflicts)) {
    for (const peer of list) {
      link(id, peer)
      link(peer, id)
    }
  }
  const conflictsWithTaken = (id: string): boolean => {
    for (const peer of peers.get(id) ?? []) if (taken.has(peer)) return true
    return false
  }
  const picked: string[] = []
  for (const id of input.ready) {
    if (picked.length >= free) break
    if (taken.has(id) || conflictsWithTaken(id)) continue
    picked.push(id)
    taken.add(id)
  }
  return picked
}
