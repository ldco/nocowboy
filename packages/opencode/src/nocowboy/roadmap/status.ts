/** Statuses that never need to stay in the active roadmap. */
export const TERMINAL_STATUSES = new Set(["done", "abandoned"])

/**
 * Every status the roadmap schema accepts after legacy aliasing. Anything else
 * (including a missing value) is corrupt data: the scheduler must not start it,
 * the sidebar must not present it as queued work, and validation rejects it.
 * This is the single set both readers share so they cannot drift apart.
 */
export const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  "done",
  "in_review",
  "merged",
  "in_progress",
  "planned",
  "blocked",
  "abandoned",
  "removed",
  "cancelled",
])

/**
 * The ticket is with the reviewer: its own review has not passed yet, so it is
 * not merged and no other worker may start it. Not complete.
 */
export const REVIEW_STATUS = "in_review"

/**
 * The ticket passed its own review and its code is merged into the trunk, but
 * the whole-roadmap audit #2 has not accepted the batch yet. A merged item is
 * NOT complete: its verify directives run in audit #2, but it does not count
 * toward progress and audit #2 is the only thing that may promote it to done.
 */
export const MERGED_STATUS = "merged"

/**
 * Legacy status aliases. `backlog` used to be a roadmap status, which collided
 * with the human-owned `docs/backlog/` folder and made the engine and the prompt
 * disagree about scope. Work in `docs/roadmap.json` is `planned`; the folder is
 * the inbox. Any `backlog` value is read as `planned`.
 */
export const LEGACY_STATUS_ALIASES: Record<string, string> = {
  backlog: "planned",
  // Legacy "review" meant merged work awaiting audit #2.
  review: MERGED_STATUS,
}

/** Normalize a legacy status to its current name (`backlog` → `planned`). */
export function normalizeStatus(status: unknown): string | undefined {
  if (typeof status !== "string") return undefined
  return LEGACY_STATUS_ALIASES[status] ?? status
}

/**
 * Whether a raw status is one the schema can act on. Legacy aliases count as
 * their normalized value; `undefined`, `null`, numbers and typos do not.
 */
export function isKnownStatus(status: unknown): boolean {
  const normalized = normalizeStatus(status)
  return normalized !== undefined && KNOWN_STATUSES.has(normalized)
}
