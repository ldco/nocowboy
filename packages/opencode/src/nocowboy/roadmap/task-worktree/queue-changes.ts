import { readFileSync } from "node:fs"
import path from "node:path"
import { extractContracts, extractContractsFromDiff, dedupeContracts, splitUnifiedDiff, type ContractEntry } from "@/nocowboy/audit/batch-review"
import { worktreeTree } from "../merge-artifact"
import { baseShaFor } from "../task-worktree-branch"
import { taskBranch } from "../id"
import { failure, git, type Ctx } from "../task-worktree-git"
import { worktreePath } from "../task-worktree-paths"
import { parseNameStatus } from "../task-worktree-status"

/** One item's reviewed state: its patch, changed paths and touched contracts. */
export interface QueueItemChanges {
  /** Repository-relative changed paths (both sides of a rename). */
  changed: string[]
  /** Unified diff against the recorded base; the combined-diff input. */
  diff: string
  /** Contracts the item's diff adds or removes, locale JSON included. */
  contracts: ContractEntry[]
}

/**
 * Per-item changed paths and diff text against the branch's recorded base.
 * This is the combined-diff input for `batch-review`: the diff is the item's
 * own patch, never the whole tree, and the base is the commit the branch was
 * created from (not the moving trunk tip).
 */
export async function queueItemChanges(
  ctx: Ctx,
  root: string,
  ids: string[],
): Promise<{ ok: true; changes: Map<string, QueueItemChanges> } | { ok: false; error: string }> {
  const changes = new Map<string, QueueItemChanges>()
  for (const id of ids) {
    const branch = taskBranch(id)
    const directory = worktreePath(root, id)
    // The reviewer approved the WORKTREE content, which may not be committed
    // yet: `finish` commits it after this point. Diffing the branch tip would
    // drop exactly that work from the batch review. The temporary-index tree is
    // the same object `recordReview` stamps, so the review sees what was
    // approved.
    const tree = worktreeTree(directory)
    if (!tree.ok) {
      return { ok: false, error: `cannot build the batch-review diff for "${id}": ${tree.error}` }
    }
    let base = await baseShaFor(ctx, root, branch)
    if (!base) {
      const mergeBase = await git(ctx, root, ["merge-base", "HEAD", branch], "batch-review merge-base", { quiet: true })
      if (!mergeBase.ok) {
        return { ok: false, error: `cannot build the batch-review diff for "${id}": ${failure(mergeBase, "merge-base failed")}` }
      }
      base = mergeBase.stdout.trim()
      if (!base) return { ok: false, error: `cannot build the batch-review diff for "${id}": the branch has no merge base` }
    }
    const nameStatus = await git(
      ctx,
      root,
      ["diff", "--find-renames=40%", "--name-status", base, tree.tree],
      "batch-review name-status",
      { quiet: true },
    )
    if (!nameStatus.ok) {
      return { ok: false, error: `cannot build the batch-review diff for "${id}": ${failure(nameStatus, "git diff failed")}` }
    }
    const changed = new Set<string>()
    for (const entry of parseNameStatus(nameStatus.stdout)) {
      changed.add(entry.path)
      if (entry.from) changed.add(entry.from)
    }
    const diff = await git(
      ctx,
      root,
      ["diff", "--find-renames=40%", "--unified=3", base, tree.tree],
      "batch-review diff",
      { quiet: true },
    )
    if (!diff.ok) {
      return { ok: false, error: `cannot build the batch-review diff for "${id}": ${failure(diff, "git diff failed")}` }
    }
    // Locale JSON keys are data, not code: a changed `en.json` line is not a
    // `t("…")` call, so the post-image key list is the only reliable surface.
    // The file comes from the reviewed worktree, never the moving trunk.
    const contracts = extractContractsFromDiff(diff.stdout)
    for (const file of splitUnifiedDiff(diff.stdout)) {
      if (!file.path.toLowerCase().endsWith(".json")) continue
      let content: string | undefined
      try {
        content = readFileSync(path.join(directory, file.path), "utf8")
      } catch {
        content = undefined
      }
      if (content === undefined) continue
      contracts.push(...extractContracts({ path: file.path, diff: file.text, content }))
    }
    changes.set(id, { changed: [...changed].sort(), diff: diff.stdout, contracts: dedupeContracts(contracts) })
  }
  return { ok: true, changes }
}
