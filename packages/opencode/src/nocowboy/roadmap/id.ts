/**
 * Roadmap item ids cross a trust boundary: the same value becomes a path
 * segment (`.nocowboy/worktrees/<id>`) and a git ref (`task/<id>`). These
 * helpers live in their own module so the roadmap validator can check id
 * collisions without pulling the git worktree runner into a pure read path.
 */

/** Every task branch shares this prefix. */
export const TASK_BRANCH_PREFIX = "task/"

/**
 * A git-safe slug for a roadmap item id. Roadmap ids are written by humans and
 * by generators, so reject anything git would reject instead of silently
 * mangling it.
 */
export function normalizeID(input: string): string | undefined {
  const safe = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/[-._]+$/, "")
    .slice(0, 80)
    .replace(/[-._]+$/, "")
  if (!safe || safe === "." || safe === "..") return undefined
  if (safe.includes("..")) return undefined
  if (safe.endsWith(".lock")) return undefined
  return safe
}

export function taskBranch(id: string): string {
  return `${TASK_BRANCH_PREFIX}${id}`
}
