/**
 * Finish, steps 10-12: keep the proof graph attached to moved files, mark the
 * row `merged` (never `done` — the completion audit decides that), run the
 * level-A regression signal, archive terminal rows and commit the metadata.
 */

import { existsSync } from "node:fs"
import path from "node:path"
import { archiveTerminalFeatures, markFeatureMerged, recordBatchVerdict, type ArchiveResult } from "./archive"
import { failure, git } from "./task-worktree-git"
import { rewriteRoadmapVerify } from "./verify-drift"
import type { FinishDeps, FinishMerged, FinishResult } from "./task-worktree-finish-types"

/** Apply the stage's rename map to the roadmap's verify paths. */
export async function promoteStage(
  run: FinishMerged,
  deps: FinishDeps,
): Promise<{ ok: true; changed: boolean } | { ok: false; result: FinishResult }> {
  const { root, id, logPath, warnings, tip, alreadyMerged, stageRenames, roadmapPath, audit, input } = run
  // Keep the proof graph attached to moved files. A stage may rename or move
  // components; the worktree cannot edit the trunk-owned roadmap, so without this
  // the old features' verify paths point at deleted paths and completion-audit
  // re-opens honest done work.
  if (!alreadyMerged && stageRenames.size > 0) {
    const drift = rewriteRoadmapVerify(root, stageRenames)
    if (!drift.ok) warnings.push(`verify-path drift not applied: ${drift.error}`)
    else if (drift.updated > 0) {
      warnings.push(`updated ${drift.updated} verify path(s) for moved files: ${drift.changed.join(", ")}`)
    }
  }
  // `finish` writes `merged`, never `done`: the completion audit is the only
  // thing that may promote it. The branch may have written its own `done`; the
  // fast-forward merge makes the branch tree authoritative, so this is the truth.
  const reviewed = existsSync(roadmapPath) ? markFeatureMerged(root, id, undefined, tip) : undefined
  if (reviewed?.ok) {
    // Durable promotion evidence on the row. `markFeatureMerged` rebuilds the
    // review trail, so this must run AFTER it.
    recordBatchVerdict(
      root,
      id,
      input.batch ?? {
        status: "waived",
        reason: "merged without a batch-review gate configured for this merge",
        at: new Date().toISOString(),
      },
    )
  }
  if (reviewed && !reviewed.ok && !/not in docs\/roadmap\.json/.test(reviewed.error ?? "")) {
    return {
      ok: false,
      result: {
        ok: false,
        merged: true,
        error: [
          `the merge landed, but the roadmap review status could not be written: ${reviewed.error ?? "unknown error"}`,
          'The item may still look planned; run worktree(action="status") to reconcile it.',
        ].join("\n"),
        audit,
        logPath,
        worktreeKept: true,
      },
    }
  }
  return { ok: true, changed: reviewed?.changed ?? false }
}

/** Level A: a cheap early signal that this merge regressed a done feature. */
export async function levelAStage(run: FinishMerged, deps: FinishDeps): Promise<{ ok: true } | { ok: false; result: FinishResult }> {
  const { ctx, logPath, onto, tip, audit } = run
  const levelA = await deps.runLevelAAudit(ctx, onto, tip)
  if (levelA.ok) return { ok: true }
  return {
    ok: false,
    result: {
      ok: false,
      merged: true,
      error: [
        levelA.cancelled
          ? "Операция отменена во время проверки регрессий. Слияние уже выполнено; item остаётся merged."
          : levelA.timedOut
            ? "Проверка регрессий (level A) превысила время ожидания. Слияние уже выполнено; item остаётся merged."
            : "level-A audit failed: this merge regressed a done feature.",
        `changed files: ${levelA.files.join(", ")}`,
        "",
        "--- level-A output (tail) ---",
        levelA.output.slice(-2000),
      ].join("\n"),
      audit,
      logPath,
      cancelled: levelA.cancelled,
      timedOut: levelA.timedOut,
      worktreeKept: true,
    },
  }
}

/** The files the status commit carries: the row, the proof, and the archives. */
function metadataPaths(root: string, artifactPath: string): string[] {
  return [
    "docs/roadmap.json",
    artifactPath,
    ...(existsSync(path.join(root, "docs", "roadmap-finished.json")) ? ["docs/roadmap-finished.json"] : []),
    ...(existsSync(path.join(root, "docs", "backlog")) ? ["docs/backlog"] : []),
  ]
}

/** The status commit message: the row moves, the archive may ride along. */
function metadataMessage(id: string, changed: boolean, archived?: ArchiveResult): string {
  if (!changed) return `docs(roadmap): record the merge audit for ${id}`
  const archive = archived && archived.moved > 0 ? `archive ${archived.moved} finished feature(s); ` : ""
  return `docs(roadmap): ${archive}move ${id} to merged`
}

/** Archive terminal rows, then carry the status and the proof in ONE commit. */
export async function metadataStage(
  run: FinishMerged,
  opts: { changed: boolean; archived?: ArchiveResult; proofPath: string },
): Promise<{ ok: true } | { ok: false; result: FinishResult }> {
  const { ctx, root, id, logPath, warnings } = run
  const { changed, archived, proofPath } = opts
  if (!needsMetadataCommit(changed, archived, proofPath)) return { ok: true }
  // The proof is roadmap metadata like the status it authorizes: the same
  // commit must carry both, so a later audit can always find the artifact
  // that justified the `merged` row.
  const paths = metadataPaths(root, path.relative(root, proofPath).replace(/\\/g, "/"))
  const add = await git(ctx, root, ["add", "--", ...paths], "Статус roadmap", { quiet: true })
  const staged = add.ok ? await git(ctx, root, ["diff", "--cached", "--quiet"], "Проверка статуса roadmap", { quiet: true }) : add
  // `diff --cached --quiet` exits 0 when the index matches HEAD; then there
  // is nothing to commit and a commit would fail with a misleading warning.
  const commit =
    add.ok && !staged.ok
      ? await git(ctx, root, ["commit", "--no-verify", "-m", metadataMessage(id, changed, archived)], "Коммит статуса roadmap", { quiet: true })
      : staged
  if (!add.ok) warnings.push(`could not commit the roadmap review status: ${failure(add, "git add failed")}`)
  else if (!staged.ok && !commit.ok) warnings.push(`could not commit the roadmap review status: ${failure(commit, "git commit failed")}`)
  return { ok: true }
}

/** Archive terminal features; failures are warnings, never merge failures. */
export function archiveStage(run: FinishMerged): ArchiveResult | undefined {
  if (!existsSync(run.roadmapPath)) return undefined
  const archived = archiveTerminalFeatures(run.root)
  if (!archived.ok) run.warnings.push(`roadmap archive failed: ${archived.error ?? "unknown error"}`)
  else run.warnings.push(...archived.warnings)
  return archived
}

/** True when the roadmap row or an archived feature makes the metadata commit needed. */
export function needsMetadataCommit(changed: boolean, archived: ArchiveResult | undefined, proofPath: string): boolean {
  return changed || (archived?.moved ?? 0) > 0 || existsSync(proofPath)
}

/**
 * Promotion and the level-A regression signal are one phase: both run after the
 * merge landed, both keep the merge and report the reason the item is not
 * promoted. The pipeline calls them as one step.
 */
export async function promoteRun(
  run: FinishMerged,
  deps: FinishDeps,
): Promise<{ ok: true; changed: boolean } | { ok: false; result: FinishResult }> {
  const promoted = await promoteStage(run, deps)
  if (!promoted.ok) return promoted
  const levelA = await levelAStage(run, deps)
  if (!levelA.ok) return levelA
  return { ok: true, changed: promoted.changed }
}
