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
import { compileVerify } from "./verify"
import { git } from "./task-worktree-git"
import type { FinishDeps, FinishResult, FinishReviewed, FinishVerified } from "./task-worktree-finish-types"

export async function verifyStage(
  run: FinishReviewed,
  deps: FinishDeps,
): Promise<{ ok: true; run: FinishVerified } | { ok: false; result: FinishResult }> {
  const { ctx, root, id, directory, logPath, warnings, rebasedTree, alreadyMerged, onto, tip, input } = run
  const roadmap = readRoadmapMerged(root)
  const feature = (roadmap.data?.features ?? []).find((item) => item?.id === id)
  if (!feature) {
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: {
        ok: false,
        error: `"${id}" is not in docs/roadmap.json, so it has no verify directives; refusing to merge an unverifiable stage.`,
        logPath,
        worktreeKept: true,
      },
    }
  }
  // A code move must move its proofs in the same merge: apply the stage's rename
  // map BEFORE the directives run, so a moved file is verified at its new path.
  const stageRenames = new Map<string, string>()
  if (!alreadyMerged) {
    const renameDiff = await git(
      ctx,
      root,
      ["diff", "--find-renames=40%", "--name-status", onto, tip],
      "Переименования stage",
      { quiet: true },
    )
    if (renameDiff.ok) {
      for (const [from, to] of parseRenameMap(renameDiff.stdout)) stageRenames.set(from, to)
    }
  }
  const compiled = compileVerify(deps.featureWithRenamedVerify(feature, stageRenames))
  if (!compiled.ok) {
    warnings.push(...(await run.rollbackDocs()))
    return { ok: false, result: { ok: false, error: `cannot verify "${id}": ${compiled.error}`, logPath, worktreeKept: true } }
  }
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
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: {
        ok: false,
        error: verified.error,
        logPath,
        cancelled: verified.cancelled,
        timedOut: verified.timedOut,
        worktreeKept: true,
      },
    }
  }
  const verifySection: VerifySection = {
    tree: rebasedTree,
    commands: verified.results,
    at: new Date().toISOString(),
    source: "finish",
  }
  const recorded = writeVerifySection(root, id, verifySection)
  if (!recorded.ok) {
    warnings.push(...(await run.rollbackDocs()))
    return { ok: false, result: { ok: false, error: `could not record the verify proof: ${recorded.error}`, logPath, worktreeKept: true } }
  }
  return { ok: true, run: { ...run, verifySection, stageRenames } }
}
