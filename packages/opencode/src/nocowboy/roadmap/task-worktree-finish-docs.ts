/**
 * Finish, steps 3-4: the stage-metadata commit in the trunk and the required
 * audit-diff gate that runs BEFORE the merge.
 *
 * Both steps are transactional with the merge: a failure undoes the metadata
 * commit (`--mixed`, so the working tree keeps the in_review text) and keeps the
 * worktree and branch for a retry.
 */

import { emitStep, failure, git } from "./task-worktree-git"
import type { FinishBase, FinishDeps, FinishDocs, FinishResult } from "./task-worktree-finish-types"

type DocsResult = { ok: true; run: FinishDocs } | { ok: false; result: FinishResult }

/** Commit the roadmap metadata (`in_review` write plus generated views). */
export async function docsStage(
  base: FinishBase,
  gate: { restorePreReview: () => void; movedToReview: boolean },
  committed: boolean,
  deps: FinishDeps,
): Promise<DocsResult> {
  const { ctx, root, id, logPath, input, roadmapPath } = base
  const preDocs = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  const preDocsHead = preDocs.ok ? preDocs.stdout.trim() : undefined
  const docs = await deps.commitTrunkDocs(
    ctx,
    gate.movedToReview ? `docs(roadmap): move ${id} to review` : undefined,
    input.roadmap,
  )
  if (!docs.ok) {
    gate.restorePreReview()
    return {
      ok: false,
      result: {
        ok: false,
        error: docs.error,
        logPath,
        cancelled: docs.cancelled,
        timedOut: docs.timedOut,
        worktreeKept: true,
      },
    }
  }
  base.warnings.push(...docs.warnings)
  // Undo the stage-metadata commit when the merge will not happen. The worktree
  // and branch always survive; only the trunk is restored.
  const rollbackDocs = async (): Promise<string[]> => {
    const out: string[] = []
    if (docs.committed) {
      const reset = await git(ctx, root, ["reset", "--mixed", preDocsHead ?? "HEAD~1"], "Откат метаданных", { quiet: true })
      if (!reset.ok) out.push(`metadata commit rollback failed: ${failure(reset, "unknown error")}`)
    }
    gate.restorePreReview()
    return out
  }
  const head = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  if (!head.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        error: failure(head, "failed to resolve trunk HEAD"),
        logPath,
        cancelled: head.cancelled,
        timedOut: head.timedOut,
        worktreeKept: true,
      },
    }
  }
  return {
    ok: true,
    run: {
      ...base,
      docs: { committed: docs.committed, warnings: docs.warnings },
      ...(preDocsHead ? { preDocsHead } : {}),
      restorePreReview: gate.restorePreReview,
      rollbackDocs,
      onto: head.stdout.trim(),
      committed: committed || docs.committed,
      roadmapPath,
    },
  }
}

/**
 * The required audit diff: the exact files this merge brings in, judged against
 * the trunk's baseline. It runs BEFORE the rebase/merge, so a rejected change
 * never lands.
 */
export async function auditGateStage(run: FinishDocs, deps: FinishDeps): Promise<{ ok: true; run: FinishDocs } | { ok: false; result: FinishResult }> {
  const { ctx, root, directory, logPath, warnings } = run
  const gateTip = await git(ctx, directory, ["rev-parse", "HEAD"], "HEAD ветки", { quiet: true })
  if (!gateTip.ok) {
    warnings.push(`audit diff gate skipped: the branch tip is unreadable (${failure(gateTip, "git rev-parse failed")})`)
    return { ok: true, run }
  }
  const gateDiff = await git(
    ctx,
    directory,
    ["diff", "--name-only", "--diff-filter=ACMRT", `${run.onto}...${gateTip.stdout.trim()}`],
    "Файлы слияния",
    { quiet: true },
  )
  if (!gateDiff.ok) {
    warnings.push(`audit diff gate skipped: the merge file list is unreadable (${failure(gateDiff, "git diff failed")})`)
    return { ok: true, run }
  }
  const files = gateDiff.stdout.split("\n").map((line) => line.trim()).filter(Boolean)
  emitStep(ctx, "audit-gate", "→ Аудит изменений (audit diff)")
  const gate = await deps.runMergeGateAudit(ctx, { trunkRoot: root, tree: directory, files })
  const auditGate = gate.ran
    ? { ran: true, ok: gate.ok, ...(gate.exitCode !== undefined ? { exitCode: gate.exitCode } : {}) }
    : undefined
  if (gate.ran && !gate.ok) {
    warnings.push(...(await run.rollbackDocs()))
    const tail = gate.output.split("\n").slice(-30).join("\n")
    return {
      ok: false,
      result: {
        ok: false,
        error: [
          gate.cancelled
            ? "Audit diff gate cancelled; nothing was merged."
            : gate.timedOut
              ? "Audit diff gate timed out; nothing was merged."
              : `audit diff gate failed (exit ${gate.exitCode ?? "?"}): the merge would land a new confirmed finding or an unaudited change.`,
          "",
          tail,
          "",
          "The merge was not performed; the worktree and branch were kept.",
          "Fix the finding (or add the missing rule), then run finish again.",
          `Repro: ${gate.command}`,
          ...(warnings.length ? ["", "warnings:", ...warnings.map((item) => `  ${item}`)] : []),
        ].join("\n"),
        logPath,
        cancelled: gate.cancelled,
        timedOut: gate.timedOut,
        worktreeKept: true,
        ...(auditGate ? { auditGate } : {}),
      },
    }
  }
  return { ok: true, run: { ...run, ...(auditGate ? { auditGate } : {}) } }
}
