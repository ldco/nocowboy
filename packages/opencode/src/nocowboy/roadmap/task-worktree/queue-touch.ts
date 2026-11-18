import { readRoadmapMerged } from "../archive"
import { buildTouchMap, importNeighbors, readDeclaredZone, type TouchItemInput, type TouchMap } from "../touch-map"
import { baseShaFor } from "../task-worktree-branch"
import { taskBranch } from "../id"
import { failure, git, type Ctx } from "../task-worktree-git"
import { worktreePath } from "../task-worktree-paths"
import { parseNameStatus, parseStatus } from "../task-worktree-status"
import { declaredDependencies } from "./declared-dependencies"

/**
 * The batch's actual touch map: each branch's changed paths from `git diff`
 * against its recorded base, the ticket's declared zone, declared `depends_on`,
 * and the one-hop import neighbours of the changed files.
 *
 * The graph is the trunk graph. A file that exists only on a branch has no
 * neighbours until it merges; that is a miss, never a false "no overlap" claim,
 * because the direct file intersection is still checked. A branch rebased onto
 * a neighbour (after an interrupted queue) can over-report changed paths — that
 * only serializes more, never less.
 */
/** The branch's recorded base, or its merge base with the trunk when none was recorded. */
async function touchBase(ctx: Ctx, root: string, id: string): Promise<{ ok: true; base: string } | { ok: false; error: string }> {
  const branch = taskBranch(id)
  const recorded = await baseShaFor(ctx, root, branch)
  if (recorded) return { ok: true, base: recorded }
  const mergeBase = await git(ctx, root, ["merge-base", "HEAD", branch], "merge-base touch map", { quiet: true })
  if (!mergeBase.ok) {
    return { ok: false, error: `cannot compute the touch map for "${id}": ${failure(mergeBase, "merge-base failed")}` }
  }
  const base = mergeBase.stdout.trim()
  if (!base) return { ok: false, error: `cannot compute the touch map for "${id}": the branch has no merge base` }
  return { ok: true, base }
}

/**
 * Every path this item touches: the committed diff against its base plus the
 * uncommitted status of its worktree. A worker that has not committed yet still
 * has its zone in the worktree, and `prepareStack` commits exactly that state,
 * so the precheck must see it too.
 */
async function changedPaths(ctx: Ctx, root: string, id: string, base: string): Promise<{ ok: true; changed: string[] } | { ok: false; error: string }> {
  const branch = taskBranch(id)
  const diff = await git(ctx, root, ["diff", "--find-renames=40%", "--name-status", base, branch], "touch map diff", {
    quiet: true,
  })
  if (!diff.ok) return { ok: false, error: `cannot compute the touch map for "${id}": ${failure(diff, "git diff failed")}` }
  const changed = new Set<string>()
  for (const entry of parseNameStatus(diff.stdout)) {
    changed.add(entry.path)
    if (entry.from) changed.add(entry.from)
  }
  const directory = worktreePath(root, id)
  const status = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "touch map status", { quiet: true })
  if (!status.ok) return { ok: false, error: `cannot compute the touch map for "${id}": ${failure(status, "git status failed")}` }
  for (const entry of parseStatus(status.stdout)) {
    changed.add(entry.path)
    if (entry.from) changed.add(entry.from)
  }
  return { ok: true, changed: [...changed] }
}

function sourceOf(feature: unknown): string | undefined {
  return feature && typeof feature === "object" && typeof (feature as { source?: unknown }).source === "string"
    ? (feature as { source: string }).source
    : undefined
}

export async function queueTouchMap(
  ctx: Ctx,
  root: string,
  ids: string[],
): Promise<{ ok: true; map: TouchMap; neighbors: Record<string, string[]> } | { ok: false; error: string }> {
  const roadmap = readRoadmapMerged(root)
  const features = new Map<string, unknown>()
  for (const feature of roadmap.data?.features ?? []) {
    if (typeof feature?.id === "string") features.set(feature.id, feature)
  }
  const items: TouchItemInput[] = []
  const allChanged: string[] = []
  for (const id of ids) {
    const base = await touchBase(ctx, root, id)
    if (!base.ok) return base
    const paths = await changedPaths(ctx, root, id, base.base)
    if (!paths.ok) return paths
    const feature = features.get(id)
    items.push({
      id,
      changed: paths.changed,
      declared: readDeclaredZone(root, sourceOf(feature)),
      dependsOn: declaredDependencies(feature),
    })
    allChanged.push(...paths.changed)
  }
  const neighbors = importNeighbors(root, allChanged)
  return { ok: true, map: buildTouchMap({ items, neighbors, width: ids.length }), neighbors }
}
