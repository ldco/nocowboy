/**
 * The proof gate for roadmap work.
 *
 * "Done" is only meaningful when there is something runnable that can fail.
 * The audit's promotion step and the worktree finish must therefore refuse a
 * ticket with no verify directive: promoting it would be a false positive
 * (the 2026-11-06 audit promoted four merged items with an empty verify list).
 *
 * Both schemas are accepted because the roadmap in the wild carries both:
 *   - `{ type: "file" | "grep" | "test" | "typecheck" | "cmd" | "agent" |
 *       "overseer" | "reviewer", ... }` (NoCowboy roadmap schema)
 *   - a plain command string (legacy / story schema).
 *
 * Pure: no filesystem, no engine.
 */

const RUNNABLE_VERIFY_TYPES = new Set([
  "file",
  "grep",
  "test",
  "typecheck",
  "cmd",
  "agent",
  "overseer",
  "reviewer",
])

/** Count the runnable proofs a feature declares. */
export function runnableVerifyCount(feature: unknown): number {
  if (!feature || typeof feature !== "object") return 0
  const verify = (feature as { verify?: unknown }).verify
  if (!Array.isArray(verify)) return 0
  let count = 0
  for (const directive of verify) {
    if (typeof directive === "string") {
      if (directive.trim().length > 0) count += 1
      continue
    }
    if (!directive || typeof directive !== "object") continue
    const type = (directive as { type?: unknown }).type
    if (typeof type === "string" && RUNNABLE_VERIFY_TYPES.has(type)) count += 1
  }
  return count
}

/** True when at least one proof can actually run. */
export function hasRunnableVerify(feature: unknown): boolean {
  return runnableVerifyCount(feature) > 0
}
