/**
 * Finish, step 7: run the feature's OWN verify directives on the rebased tree.
 *
 * The directives come from the roadmap, never from the caller: a stage cannot
 * merge while omitting the tests the plan says prove it. A green run on the same
 * tree is reused instead of executed twice.
 */

import { readRoadmapMerged } from "./archive"
import { readVerifySection, writeVerifySection, type VerifySection } from "./merge-artifact"
import { parseRenameMap } from "./verify-drift"
import { compileVerifyTier } from "./verify-tier"
import { git } from "./task-worktree-git"
import type { FinishDeps, FinishResult, FinishReviewed, FinishVerified } from "./task-worktree-finish-types"

/** Refuse the merge: roll the docs edits back and keep the worktree for a fix. */
async function refuse(
  run: FinishReviewed,
  error: string,
  extra: { cancelled?: boolean; timedOut?: boolean } = {},
): Promise<{ ok: false; result: FinishResult }> {
  run.warnings.push(...(await run.rollbackDocs()))
  return { ok: false, result: { ok: false, error, logPath: run.logPath, worktreeKept: true, ...extra } }
}

/** The stage's rename map, so a moved file is verified at its new path. */
async function renamesOf(run: FinishReviewed): Promise<Map<string, string>> {
  const { ctx, root, onto, tip, alreadyMerged } = run
  const renames = new Map<string, string>()
  if (alreadyMerged) return renames
  const diff = await git(ctx, root, ["diff", "--find-renames=40%", "--name-status", onto, tip], "Переименования stage", {
    quiet: true,
  })
  if (!diff.ok) return renames
  for (const [from, to] of parseRenameMap(diff.stdout)) renames.set(from, to)
  return renames
}

export async function verifyStage(
  run: FinishReviewed,
  deps: FinishDeps,
): Promise<{ ok: true; run: FinishVerified } | { ok: false; result: FinishResult }> {
  const { ctx, id, directory, rebasedTree, warnings, root } = run
  const roadmap = readRoadmapMerged(root)
  const feature = (roadmap.data?.features ?? []).find((item) => item?.id === id)
  if (!feature) {
    return refuse(
      run,
      `"${id}" is not in docs/roadmap.json, so it has no verify directives; refusing to merge an unverifiable stage.`,
    )
  }
  // A code move must move its proofs in the same merge: the rename map is applied
  // BEFORE the directives run, so a moved file is verified at its new path.
  const stageRenames = await renamesOf(run)
  // Only the item's own proof gates its merge: a `release` directive is the
  // project gate and runs once per audit, not in every stage (ADR-031 D1).
  const compiled = compileVerifyTier(deps.featureWithRenamedVerify(feature, stageRenames), "stage")
  if (!compiled.ok) return refuse(run, `cannot verify "${id}": ${compiled.error}`)
  const expected = compiled.commands.map((command) => command.cmd)
  const cached = readVerifySection(root, id)
  const reusable =
    cached.ok &&
    cached.section.tree === rebasedTree &&
    cached.section.commands.length === expected.length &&
    cached.section.commands.every((command, index) => command.cmd === expected[index] && command.exit === 0)
  if (reusable && cached.ok) {
    warnings.push(`verify reused for tree ${rebasedTree.slice(0, 12)}`)
    return { ok: true, run: { ...run, verifySection: cached.section, stageRenames } }
  }
  const verified = await deps.runVerify(ctx, directory, compiled.commands)
  if (!verified.ok) {
    return refuse(run, verified.error, { cancelled: verified.cancelled, timedOut: verified.timedOut })
  }
  const verifySection: VerifySection = {
    tree: rebasedTree,
    commands: verified.results,
    at: new Date().toISOString(),
    source: "finish",
  }
  const recorded = writeVerifySection(root, id, verifySection)
  if (!recorded.ok) return refuse(run, `could not record the verify proof: ${recorded.error}`)
  return { ok: true, run: { ...run, verifySection, stageRenames } }
}
