/**
 * Types for the `finish` stage pipeline.
 *
 * The stages share one mutable `FinishRun` (what the merge has learned so far)
 * and one `FinishDeps` (the helpers that still live in the runner module). The
 * split keeps every stage small and lets the runner pass its own functions in
 * without an import cycle: `task-worktree.ts` imports `finish`, never the other
 * way round.
 */

import type { SandboxConfig } from "@/nocowboy/sandbox/policy"
import type { SandboxRecord } from "@/nocowboy/sandbox/store"
import type { FeatureReviewBatch } from "./archive"
import type { ReviewSection, SandboxSection, VerifyCommandResult, VerifySection } from "./merge-artifact"
import type { MergeAudit } from "./task-worktree-merge-audit"
import type { Ctx } from "./task-worktree-git"
import type { TaskWorktreeInfo } from "./task-worktree-paths"
import type { WorktreeRunOptions } from "./worktree-runner"

export type FinishResult =
  | {
      ok: true
      info: TaskWorktreeInfo
      sha: string
      committed: boolean
      warnings: string[]
      audit: MergeAudit
      /** The verify run recorded in the proof (new or reused for the same tree). */
      verify: VerifySection
      /** The required audit-diff gate; `ran: false` when the repo has not adopted it. */
      auditGate?: { ran: boolean; ok: boolean; exitCode?: number }
      logPath: string
    }
  | {
      ok: false
      error: string
      conflicts?: string[]
      merged?: boolean
      rolledBack?: boolean
      audit?: MergeAudit
      logPath?: string
      cancelled?: boolean
      timedOut?: boolean
      /** The worktree directory still exists (preserved for a retry). */
      worktreeKept?: boolean
      /** The audit-diff gate rejected the merge. */
      auditGate?: { ran: boolean; ok: boolean; exitCode?: number }
    }

export type FinishInput = {
  root: string
  id: string
  message?: string
  /**
   * The batch-review verdict that governed this merge. The queue hands its own
   * down; a direct `finish` has no gate and records an explicit `waived`. Either
   * way the roadmap row carries durable promotion evidence instead of a hole.
   */
  batch?: FeatureReviewBatch
  /** Current sandbox configuration, used to record a fallback profile honestly. */
  sandbox?: SandboxConfig
  /** Test seam: the environment the worker inherited (defaults to process.env). */
  env?: Record<string, string | undefined>
} & WorktreeRunOptions

/** The sandbox decision a finish runs under. */
export type SandboxPlan =
  | { ok: true; record: SandboxRecord; warnings: string[] }
  | { ok: false; error: string }

/** The stage-metadata commit `finish` makes in the trunk before the merge. */
export interface DocsCommit {
  committed: boolean
  warnings: string[]
}

export interface VerifyRunFailure {
  ok: false
  error: string
  output?: string
  cancelled?: boolean
  timedOut?: boolean
  results: VerifyCommandResult[]
}

/** What preflight establishes: the target, the sandbox and the log. */
export interface FinishBase {
  input: FinishInput
  root: string
  ctx: Ctx
  id: string
  branch: string
  directory: string
  logPath: string
  roadmapPath: string
  warnings: string[]
  /** The sandbox decision; the proof records it. */
  sandbox: SandboxPlan & { ok: true }
}

/** Preflight result: everything but the sandbox decision. */
export type FinishTarget = Omit<FinishBase, "sandbox">

/** The stage-metadata commit, its rollback and the pre-review roadmap text. */
export type FinishDocs = FinishBase & {
  docs: DocsCommit
  preDocsHead?: string
  restorePreReview: () => void
  rollbackDocs: () => Promise<string[]>
  /** The trunk commit the rebase targets and the merge must move from. */
  onto: string
  committed: boolean
  auditGate?: { ran: boolean; ok: boolean; exitCode?: number }
}

/** The rebased branch tip and tree the merge will land. */
export type FinishTree = FinishDocs & {
  alreadyMerged: boolean
  tip: string
  rebasedTree: string
}

/** The reviewer's verdict re-anchored to the tree that will merge. */
export type FinishReviewed = FinishTree & { stagedReview: ReviewSection }

/** The verify proof for that same tree and the stage's rename map. */
export type FinishVerified = FinishReviewed & {
  verifySection: VerifySection
  stageRenames: Map<string, string>
}

/** The landed merge and its deterministic audit. */
export type FinishMerged = FinishVerified & { headAfter: string; audit: MergeAudit }

/** A stage result: continue the pipeline, or stop with the reported outcome. */
export type FinishStep = { ok: true } | { ok: false; result: FinishResult }

/** The helpers `finish` still borrows from `task-worktree.ts`. */
export interface FinishDeps {
  commitWorktree(
    ctx: Ctx,
    directory: string,
    id: string,
    message?: string,
  ): Promise<
    | { ok: true; committed: boolean }
    | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }
  >
  finishGate(root: string, id: string): { ok: true; review: ReviewSection } | { ok: false; error: string }
  commitTrunkDocs(
    ctx: Ctx,
    message: string | undefined,
    roadmap: WorktreeRunOptions["roadmap"],
  ): Promise<{ ok: true; committed: boolean; warnings: string[] } | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }>
  humanBacklogGuard(
    ctx: Ctx,
    directory: string,
    base: string | undefined,
  ): Promise<{ ok: true } | { ok: false; error: string }>
  resolveSandboxForFinish(input: {
    root: string
    id: string
    sandbox?: SandboxConfig
    env?: Record<string, string | undefined>
  }): SandboxPlan
  sandboxSection(record: SandboxRecord): SandboxSection
  runMergeGateAudit(
    ctx: Ctx,
    input: { trunkRoot: string; tree: string; files: string[] },
  ): Promise<{
    ran: boolean
    ok: boolean
    exitCode?: number
    output: string
    command: string
    cancelled?: boolean
    timedOut?: boolean
  }>
  recoverInterrupted(ctx: Ctx, directory: string, wasRebase: boolean): Promise<string[]>
  runVerify(
    ctx: Ctx,
    directory: string,
    commands: Array<{ cmd: string }>,
  ): Promise<{ ok: true; results: VerifyCommandResult[] } | VerifyRunFailure>
  featureWithRenamedVerify(feature: unknown, renames: Map<string, string>): unknown
  runLevelAAudit(
    ctx: Ctx,
    from: string,
    to: string,
  ): Promise<{ ran: boolean; ok: boolean; files: string[]; output: string; cancelled?: boolean; timedOut?: boolean }>
}
