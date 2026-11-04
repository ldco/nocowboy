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
  "in_progress",
  "planned",
  "blocked",
  "abandoned",
  "removed",
  "cancelled",
])

/**
 * Implementation is finished but the whole-roadmap audit has not passed yet.
 * A reviewed item is NOT complete: it still owns a counted state and its verify
 * directives run in audit #2, but it does not count toward progress.
 */
export const REVIEW_STATUS = "in_review"

/**
 * Legacy status aliases. `backlog` used to be a roadmap status, which collided
 * with the human-owned `docs/backlog/` folder and made the engine and the prompt
 * disagree about scope. Work in `docs/roadmap.json` is `planned`; the folder is
 * the inbox. Any `backlog` value is read as `planned`.
 */
export const LEGACY_STATUS_ALIASES: Record<string, string> = {
  backlog: "planned",
  review: REVIEW_STATUS,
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
