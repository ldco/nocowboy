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
 * `item-review` is running: the reviewer (LLM) is checking the item against its
 * acceptance criteria before merge. Not merged, not complete, and no other
 * worker may start it.
 */
export const REVIEW_STATUS = "in_review"

/**
 * The code is in the trunk and the item is **awaiting completion-audit**.
 * `item-review` already passed before the merge; what is missing now is the
 * 0-LLM whole-roadmap gate. A merged item is NOT complete and NOT "reviewed":
 * its verify directives run in the completion audit, it does not count toward
 * progress, and only a passing completion audit may promote it to `done`.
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
  // Legacy data alias: older roadmap files wrote "review" for work that is
  // merged and awaiting completion-audit. `review` is not a status and is
  // never written; it is only read as `merged`.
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
