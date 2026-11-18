import { regenerateRoadmapDocs } from "../docs-regen"
import { isCommittableTrunkPath, type RoadmapMetadataConfig } from "../metadata"
import { classifyTrunkChanges, parseStatus } from "../task-worktree-status"
import { failure, git, type Ctx } from "../task-worktree-git"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"

export type CommitDocsResult =
  | { ok: true; committed: boolean; warnings: string[] }
  | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }

/** Commit the trunk's roadmap-doc changes so the rebase has a clean history. */
export async function commitTrunkDocs(
  ctx: Ctx,
  message = "docs(roadmap): record stage metadata",
  metadata?: RoadmapMetadataConfig,
): Promise<CommitDocsResult> {
  const root = ctx.root
  // Refresh the generated views from the roadmap JSON before checking the tree,
  // so they ride the same metadata commit as the status change. A project that
  // declares its own generator runs that one too (ADR-018).
  const regen = regenerateRoadmapDocs(root, metadata?.generate)
  const status = await git(ctx, root, ["status", "--porcelain", "--untracked-files=all"], "Проверка trunk", { quiet: true })
  if (!status.ok) {
    return { ok: false, error: failure(status, "failed to read trunk status"), cancelled: status.cancelled, timedOut: status.timedOut }
  }
  const changes = classifyTrunkChanges(parseStatus(status.stdout), (file) => isCommittableTrunkPath(file, metadata))
  if (changes.blocked.length > 0) {
    return {
      ok: false,
      error: [
        "the main workspace has changes outside roadmap metadata:",
        ...changes.blocked.map((entry) => `  ${entry.code} ${entry.path}`),
        "Commit or stash them, then run finish again. The task branch is untouched.",
        "A file this stage legitimately generates belongs in nocowboy.json → roadmap.metadata_paths; the harness commits it with the stage metadata then.",
      ].join("\n"),
    }
  }
  if (changes.allowed.length === 0) return { ok: true, committed: false, warnings: [] }

  const warnings: string[] = []
  if (!regen.ok) warnings.push(`docs regeneration failed: ${regen.error ?? "unknown error"}`)
  const paths = Array.from(new Set(changes.allowed.flatMap((entry) => [entry.path, ...(entry.from ? [entry.from] : [])])))
  const added = await git(ctx, root, ["add", "-A", "--", ...paths], "Подготовка метаданных roadmap", { quiet: true })
  if (!added.ok) {
    return { ok: false, error: failure(added, "failed to stage roadmap metadata"), cancelled: added.cancelled, timedOut: added.timedOut }
  }
  const staged = await git(ctx, root, ["diff", "--cached", "--quiet"], "Проверка метаданных", { quiet: true })
  if (staged.ok) return { ok: true, committed: false, warnings }
  // Metadata only: the branch commit already passed the repo's hooks, and the
  // post-merge verify-roadmap is the authoritative check. Re-running the full
  // hook suite here would execute every feature's tests twice per stage.
  const commit = await git(ctx, root, ["commit", "--no-verify", "-m", message], "Коммит метаданных roadmap", {
    quiet: true,
  })
  if (!commit.ok) {
    return { ok: false, error: failure(commit, "failed to commit roadmap metadata"), cancelled: commit.cancelled, timedOut: commit.timedOut }
  }
  // This commit is the run's own trunk movement: rebase the drift baseline so
  // the next stage does not mistake it for a foreign writer.
  WorkspaceLease.noteTrunk(root)
  return { ok: true, committed: true, warnings }
}
