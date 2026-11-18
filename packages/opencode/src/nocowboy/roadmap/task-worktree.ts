// Isolated task worktrees — one branch and one directory per roadmap item.
//
// The roadmap conductor used to implement every item in the human's working
// tree: a half-finished stage leaked into the next one, and a broken stage could
// not be abandoned without touching the code the user was editing. This module
// gives each item its own git worktree and branch, so concurrent workers cannot
// overwrite each other and the trunk stays clean until a verified merge.
//
// Layout (inside the repository, but gitignored):
//
//   .nocowboy/worktrees/<item-id>      ← worktree directory
//   task/<item-id>                     ← branch, based on the trunk at start
//
// The base branch is recorded in git config (`branch.<name>.nocowboyBase`) for
// the same reason the sandbox orchestration records it: a branch created with
// `git worktree add -b` has no memory of where it came from, so merge-back would
// otherwise have to guess a base.
//
// Every command runs through `worktree-runner.ts`: asynchronous, streamed, with
// a hard timeout, a no-output watchdog and process-group cancellation. A merge
// must never freeze the TUI with no output.

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { AUDIT_BASELINES } from "@/nocowboy/audit/baseline"
import { rewriteVerifyPath } from "./verify-drift"
import { runMergeQueue, stackCommandsFor, stackVerifyCommands, type QueueStepOutcome } from "./merge-queue"
import {
  dedupeContracts,
  extractContracts,
  extractContractsFromDiff,
  renderBatchReviewVerdict,
  splitUnifiedDiff,
  type BatchReviewItem,
  type BatchReviewVerdict,
  type ContractEntry,
} from "@/nocowboy/audit/batch-review"
import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"
import {
  buildTouchMap,
  importNeighbors,
  interactionSurface,
  readDeclaredZone,
  writeTouchMapState,
  type InteractionSurface,
  type TouchItemInput,
  type TouchMap,
} from "./touch-map"
import { clearWorkerSession, clearApproval, recordApproval } from "./worker-session"
import { runFinish } from "./task-worktree-finish-run"
import type { FinishDeps, FinishInput, FinishResult } from "./task-worktree-finish-types"
import { ensureLinkedTask, type LinkedTaskSummary, type TaskLinkSender } from "./task-link"
import { regenerateRoadmapDocs } from "./docs-regen"
import {
  BUILTIN_COMMIT_PATHS,
  HARNESS_RUNTIME_DIRS,
  isCommittableTrunkPath,
  type RoadmapMetadataConfig,
} from "./metadata"

/** Files a roadmap stage may auto-commit (the human backlog is excluded). */
export { BUILTIN_COMMIT_PATHS as ROADMAP_DOC_PATHS } from "./metadata"
import path from "node:path"
import {
  archiveTerminalFeatures,
  auditFailedFor,
  markFeatureInProgress,
  markFeatureInReview,
  markFeatureMerged,
  readFeatureStatus,
  readRoadmapMerged,
  recordBatchVerdict,
  requeueFeature,
  type FeatureReviewBatch,
} from "./archive"
import { MERGED_STATUS, REVIEW_STATUS, TERMINAL_STATUSES, normalizeStatus } from "./status"
import {
  changedPathsSince,
  composeArtifact,
  mergeArtifactRelativePath,
  clearProofStaging,
  readReviewSection,
  readVerifySection,
  reanchorReview,
  requiredDomainChecks,
  validateDomainChecks,
  validateReviewForApproval,
  verifyMergeArtifact,
  writeMergeArtifact,
  worktreeTree,
  type ReviewSection,
  type SandboxSection,
  type VerifyCommandResult,
} from "./merge-artifact"
import { compileVerify, hasRunnableVerify } from "./verify"
import {
  decideProfile,
  isHighRisk,
  needsDocker,
  validateWaiver,
  type SandboxConfig,
} from "@/nocowboy/sandbox/policy"
import { probeDocker } from "@/nocowboy/sandbox/docker"
import {
  clearSandboxRecord,
  readSandboxRecord,
  writeSandboxRecord,
  type SandboxRecord,
} from "@/nocowboy/sandbox/store"
import {
  createWorktreeLog,
  resolveTimeouts,
  runCommand,
  type CommandKind,
  type WorktreeLog,
  type WorktreeProgress,
  type WorktreeRunOptions,
  type WorktreeTimeouts,
} from "./worktree-runner"

import { TASK_BRANCH_PREFIX, normalizeID, taskBranch } from "./id"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"
import { FOREIGN_SECTION_WAIT_MS, withTrunkLock } from "./trunk-lock"
import { LockTimeout } from "@/nocowboy/workspace/file-lock"
import { cleanupEnvironmentForItem } from "@/nocowboy/governor/environment"
import { governorLimits } from "@/nocowboy/governor/runtime"
import type { GovernorLimits } from "@/nocowboy/governor/limits"
import type { HeavyGovernor } from "@/nocowboy/governor/heavy"
import type { MetricsSink } from "./metrics"
import {
  BASE_CONFIG_KEY,
  BASE_SHA_CONFIG_KEY,
  HUMAN_BACKLOG_PATHS,
  WORKTREE_DIR,
  isHumanBacklogPath,
  isTaskWorktreeRoot,
  parseWorktreeList,
  taskWorktrees,
  worktreePath,
  type ListedWorktree,
  type TaskWorktreeInfo,
} from "./task-worktree-paths"
import {
  classifyTrunkChanges,
  humanBacklogDestroyed,
  isRoadmapDocPath,
  parseNameStatus,
  parseStatus,
  type StatusEntry,
} from "./task-worktree-status"
import { conflictsFromOutput, evaluateMergeAudit, type AuditCheck, type MergeAudit } from "./task-worktree-merge-audit"
import {
  NOOP_LOG,
  emitStep,
  failure,
  git,
  interrupted,
  makeContext,
  type Ctx,
  type GitResult,
} from "./task-worktree-git"
import { baseFor, baseShaFor, branchExists, currentBranch, ensureExcluded, locateRoot } from "./task-worktree-branch"

export { TASK_BRANCH_PREFIX, normalizeID, taskBranch } from "./id"
export {
  BASE_CONFIG_KEY,
  BASE_SHA_CONFIG_KEY,
  HUMAN_BACKLOG_PATHS,
  WORKTREE_DIR,
  isHumanBacklogPath,
  isTaskWorktreeRoot,
  parseWorktreeList,
  taskWorktrees,
  worktreePath,
  type ListedWorktree,
  type TaskWorktreeInfo,
}
export { classifyTrunkChanges, humanBacklogDestroyed, isRoadmapDocPath, parseNameStatus, parseStatus }
export type { StatusEntry }
export { conflictsFromOutput, evaluateMergeAudit }
export type { AuditCheck, MergeAudit }
export type { GitResult }

/** The `risk` marker on a roadmap feature, when it is `high`. */
export function featureSandboxRisk(root: string, id: string): "high" | undefined {
  const roadmap = readRoadmapMerged(root)
  const feature = roadmap.data?.features?.find((entry) => entry.id === id)
  return isHighRisk(feature?.risk) ? "high" : undefined
}

/**
 * Decide the sandbox profile for an item. Docker availability is probed only
 * when the resolved mode needs it; tests inject it instead of spawning docker.
 */
function resolveSandbox(input: {
  root: string
  id: string
  sandbox?: SandboxConfig
  dockerAvailable?: boolean
  env?: Record<string, string | undefined>
  appliedBy: "start" | "finish"
}): { ok: true; record: SandboxRecord; warnings: string[] } | { ok: false; error: string } {
  const risk = featureSandboxRisk(input.root, input.id)
  const needs = needsDocker(input.sandbox, risk)
  const dockerAvailable = input.dockerAvailable ?? (needs ? probeDocker().ok : false)
  const decision = decideProfile({
    config: input.sandbox,
    risk,
    dockerAvailable,
    ...(input.env ? { env: input.env } : {}),
  })
  if (!decision.ok) return decision
  return {
    ok: true,
    record: {
      version: 1,
      feature: input.id,
      ...(risk ? { risk } : {}),
      profile: decision.profile,
      at: new Date().toISOString(),
      applied_by: input.appliedBy,
    },
    warnings: decision.warnings,
  }
}

/**
 * The merge gate for the sandbox. A high-risk item merges only with a recorded
 * docker profile (or a live human waiver); an ordinary item that started before
 * the profile existed gets an honest `applied_by: "finish"` fallback.
 */
function resolveSandboxForFinish(input: {
  root: string
  id: string
  sandbox?: SandboxConfig
  env?: Record<string, string | undefined>
}): { ok: true; record: SandboxRecord; warnings: string[] } | { ok: false; error: string } {
  const id = input.id
  const risk = featureSandboxRisk(input.root, id)
  const stored = readSandboxRecord(input.root, id)
  if (stored.ok) {
    const warnings: string[] = []
    if (stored.record.profile.mode === "off") {
      const waiver = validateWaiver(stored.record.profile.waiver)
      if (!waiver.ok) {
        return { ok: false, error: `"${id}" runs with sandbox mode "off", but its human waiver is no longer valid: ${waiver.error}` }
      }
      warnings.push(
        `"${id}" merges under a human sandbox waiver (owner: ${stored.record.profile.waiver?.owner}, expires: ${stored.record.profile.waiver?.expires}); completion-audit will report it.`,
      )
    }
    if (risk === "high" && stored.record.profile.mode !== "docker") {
      return {
        ok: false,
        error: [
          `"${id}" is risk: high, but its recorded sandbox is "${stored.record.profile.mode}".`,
          "Docker execution isolation is required for a high-risk item; it does not merge unsandboxed.",
          'Re-run worktree(action="start") with sandbox.mode="docker", or obtain an explicit human waiver with sandbox.mode="off".',
        ].join("\n"),
      }
    }
    return { ok: true, record: stored.record, warnings }
  }

  if (risk === "high") {
    return {
      ok: false,
      error: [
        `"${id}" is risk: high, but no sandbox profile was applied (${stored.error}).`,
        "Docker execution isolation is required for a high-risk item; it does not merge unsandboxed.",
        'Re-run worktree(action="start") with sandbox.mode="docker", or obtain an explicit human waiver with sandbox.mode="off".',
      ].join("\n"),
    }
  }

  // Ordinary item started before the sandbox profile existed. Record the truth:
  // execution isolation was NOT applied at start, so the merge proof says so.
  const fallback = decideProfile({ config: input.sandbox, risk, dockerAvailable: false, ...(input.env ? { env: input.env } : {}) })
  if (!fallback.ok) return fallback
  return {
    ok: true,
    record: {
      version: 1,
      feature: id,
      profile: fallback.profile,
      at: new Date().toISOString(),
      applied_by: "finish",
    },
    warnings: [
      ...fallback.warnings,
      "sandbox profile was not recorded at start; it is recorded at merge instead (the worker already ran without execution isolation).",
    ],
  }
}

/** The profile as it is recorded in the merge-proof artifact. */
function sandboxSection(record: SandboxRecord): SandboxSection {
  return {
    mode: record.profile.mode,
    network: record.profile.network,
    env_scrubbed: [...record.profile.env_scrubbed],
    ...(record.profile.docker ? { docker: { ...record.profile.docker } } : {}),
    ...(record.profile.waiver ? { waiver: { ...record.profile.waiver } } : {}),
    applied_by: record.applied_by,
    at: record.at,
  }
}



export interface WorktreeStep {
  cwd: "root" | "worktree"
  args: string[]
  description: string
}


export function planCreate(input: {
  root: string
  id: string
  base: string
  /** Resolved commit the branch starts from; makes merge proof possible. */
  baseSha?: string
}): { info: TaskWorktreeInfo; steps: WorktreeStep[] } {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return {
    info: { id: input.id, directory, branch, base: input.base },
    steps: [
      {
        cwd: "root",
        args: ["worktree", "add", "-b", branch, directory, input.base],
        description: `create worktree ${directory} on ${branch} from ${input.base}`,
      },
      {
        cwd: "root",
        args: ["config", `branch.${branch}.${BASE_CONFIG_KEY}`, input.base],
        description: `record base branch ${input.base}`,
      },
      ...(input.baseSha
        ? [
            {
              cwd: "root" as const,
              args: ["config", `branch.${branch}.${BASE_SHA_CONFIG_KEY}`, input.baseSha],
              description: `record base commit ${input.baseSha}`,
            },
          ]
        : []),
    ],
  }
}

/**
 * Steps after the worktree's pending work has been committed. The rebase target
 * is the trunk's *current* HEAD (the runner passes the SHA), not the recorded
 * base: another task may have merged while this one was working.
 */
export function planFinish(input: {
  root: string
  id: string
  rebaseOnto: string
}): { info: TaskWorktreeInfo; steps: WorktreeStep[] } {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return {
    info: { id: input.id, directory, branch },
    steps: [
      { cwd: "worktree", args: ["rebase", input.rebaseOnto], description: `rebase ${branch} onto ${input.rebaseOnto}` },
      { cwd: "root", args: ["merge", "--ff-only", branch], description: `fast-forward merge ${branch}` },
      { cwd: "root", args: ["worktree", "remove", "--force", directory], description: `remove worktree ${directory}` },
      { cwd: "root", args: ["branch", "-d", branch], description: `delete branch ${branch}` },
    ],
  }
}

export function planAbort(input: { root: string; id: string }): WorktreeStep[] {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return [
    { cwd: "root", args: ["worktree", "remove", "--force", directory], description: `remove worktree ${directory}` },
    { cwd: "root", args: ["branch", "-D", branch], description: `delete branch ${branch}` },
  ]
}




// ── Git runner ────────────────────────────────────────────────────────────






export interface StartInput {
  root: string
  id: string
  base?: string
  /** Test seam; production uses the NUTAUSIK MCP client. */
  taskLink?: TaskLinkSender
  /** The resolved `sandbox` configuration block. */
  sandbox?: SandboxConfig
  /** Test seam: docker availability. Production probes `docker info` lazily. */
  dockerAvailable?: boolean
  /** Test seam: the environment the worker would inherit (defaults to process.env). */
  env?: Record<string, string | undefined>
}

export type StartResult =
  | {
      ok: true
      info: TaskWorktreeInfo
      created: boolean
      logPath: string
      /** The one NUTAUSIK task linked to this roadmap item, when linked. */
      task?: LinkedTaskSummary
      /** The sandbox profile applied for this worktree. */
      sandbox?: SandboxRecord
      warnings?: string[]
    }
  | { ok: false; error: string; logPath?: string; cancelled?: boolean; timedOut?: boolean }

interface VerifyRunFailure {
  ok: false
  error: string
  output?: string
  cancelled?: boolean
  timedOut?: boolean
  results: VerifyCommandResult[]
}

/**
 * Run verify commands in the worktree. Every result is recorded (command, exit
 * code, duration) so `finish` can write the proof and so a retry on the same
 * tree can reuse a green run instead of executing it again.
 *
 * `--no-verify` is deliberately absent here: this IS the verification gate, and
 * its output is streamed so the user can see what is running.
 */
async function runVerify(
  ctx: Ctx,
  directory: string,
  commands: Array<{ cmd: string }>,
): Promise<{ ok: true; results: VerifyCommandResult[] } | VerifyRunFailure> {
  const results: VerifyCommandResult[] = []
  for (const { cmd } of commands) {
    const result = await runCommand({
      cwd: directory,
      argv: ["bash", "-lc", cmd],
      stepKey: "verify",
      step: `Проверка: ${cmd}`,
      timeoutMs: ctx.timeouts.verifyTimeoutMs,
      stallMs: ctx.timeouts.stallMs,
      signal: ctx.signal,
      onProgress: ctx.onProgress,
      log: ctx.log,
      item: ctx.item,
      environmentRoot: ctx.root,
      ...(ctx.metrics ? { metrics: ctx.metrics } : {}),
      ...(ctx.governor ? { governor: ctx.governor } : {}),
      governorLimits: ctx.governorLimits,
    })
    results.push({ cmd, exit: result.code ?? (result.ok ? 0 : 1), duration_ms: result.elapsedMs })
    if (result.ok) continue
    if (result.cancelled) {
      return {
        ok: false,
        error: `Операция отменена во время проверки: ${cmd}. Worktree и ветка сохранены; слияние не выполнялось.`,
        cancelled: true,
        results,
      }
    }
    if (result.timedOut) {
      return {
        ok: false,
        error: [
          `Проверка превысила время ожидания (${Math.round(ctx.timeouts.verifyTimeoutMs / 1000)}с): ${cmd}`,
          "Worktree и ветка сохранены; слияние не выполнялось.",
          result.error ?? "",
        ]
          .filter(Boolean)
          .join("\n"),
        timedOut: true,
        results,
      }
    }
    const output = `${result.stdout}\n${result.stderr}`.trim()
    const tail = output.split("\n").slice(-30).join("\n")
    return {
      ok: false,
      output,
      results,
      error: [
        `verification failed in the worktree: ${cmd}`,
        tail ? `\n${tail}` : "",
        "\nThe task branch is untouched; fix it, verify again, then finish.",
      ].join(""),
    }
  }
  return { ok: true, results }
}

export type { FinishInput, FinishResult }

export type AbortResult =
  | { ok: true; info: TaskWorktreeInfo; warnings: string[]; logPath: string; cancelled?: boolean }
  | { ok: false; error: string; logPath?: string; cancelled?: boolean; timedOut?: boolean }

/**
 * Create (or re-attach) the worktree for an item. Idempotent: a second call
 * after a crash returns the existing branch instead of failing the stage.
 */
async function startInternal(input: StartInput & WorktreeRunOptions): Promise<StartResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)

  // Rework: a merged row whose completion-audit failed is being started again.
  // It must leave `merged` before the lifecycle can run (review refuses to
  // downgrade a merged row), so it re-enters the queue as `planned`. A merged
  // row that passed the audit is not in any batch, so it is never touched here.
  if (readFeatureStatus(root, id) === MERGED_STATUS && auditFailedFor(root, id)) {
    const requeued = requeueFeature(root, id, "rework: a failed completion-audit reopened the item")
    if (!requeued.ok) return { ok: false, error: requeued.error ?? `could not requeue "${id}"`, logPath: ctx.log.path }
  }

  const warnings: string[] = []
  const sandbox = resolveSandbox({
    root,
    id,
    ...(input.sandbox ? { sandbox: input.sandbox } : {}),
    ...(input.dockerAvailable !== undefined ? { dockerAvailable: input.dockerAvailable } : {}),
    ...(input.env ? { env: input.env } : {}),
    appliedBy: "start",
  })
  if (!sandbox.ok) {
    return { ok: false, error: `sandbox policy refused "${id}": ${sandbox.error}`, logPath: ctx.log.path }
  }
  warnings.push(...sandbox.warnings)
  const roadmapFeature = readRoadmapMerged(root).data?.features?.find((entry) => entry.id === id)
  // An item without a runnable verify directive cannot merge: `finish` refuses
  // it and the run's admission never claims it (ADR-025). Say so at a manual
  // start so an override knows the merge will refuse until the proof exists.
  if (roadmapFeature && !hasRunnableVerify(roadmapFeature)) {
    warnings.push(
      `"${id}" has no runnable verify directive: the merge gate will refuse it. ` +
        `Author the proof in the backlog ticket and run \`nocowboy roadmap backfill-verify\`, or add a runnable "verify" to docs/roadmap.json.`,
    )
  }
  const recordedProfile = writeSandboxRecord(root, sandbox.record)
  if (!recordedProfile.ok) {
    if (sandbox.record.risk === "high") {
      return {
        ok: false,
        error: [
          `the sandbox profile for the high-risk item "${id}" could not be recorded: ${recordedProfile.error}`,
          "Refusing to start: a high-risk item must be provably sandboxed before a worker runs.",
        ].join("\n"),
        logPath: ctx.log.path,
      }
    }
    warnings.push(`sandbox profile not recorded: ${recordedProfile.error}`)
  }

  const branch = taskBranch(id)
  const directory = worktreePath(root, id)

  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  if (!listed.ok) return { ok: false, error: failure(listed, "failed to list worktrees"), logPath: ctx.log.path }
  const existing = taskWorktrees(root, parseWorktreeList(listed.stdout)).find((item) => item.id === id)
  if (existing) {
    const linked = await linkTask(root, id, input.taskLink)
    return {
      ok: true,
      info: { ...existing, base: await baseFor(ctx, root, branch) },
      created: false,
      logPath: ctx.log.path,
      sandbox: sandbox.record,
      ...(warnings.length ? { warnings } : {}),
      ...linked,
    }
  }

  const base = (input.base ?? "").trim() || (await currentBranch(ctx, root))
  if (!base) {
    return {
      ok: false,
      error: "the main workspace is on a detached HEAD; check out a branch before starting a task worktree",
      logPath: ctx.log.path,
    }
  }
  const verified = await git(ctx, root, ["rev-parse", "--verify", `${base}^{commit}`], "Проверка базовой ветки", { quiet: true })
  const baseSha = verified.ok ? verified.stdout.trim() : undefined
  if (!verified.ok) {
    if (interrupted(verified)) {
      return { ok: false, error: failure(verified, "base check interrupted"), logPath: ctx.log.path, cancelled: verified.cancelled, timedOut: verified.timedOut }
    }
    return { ok: false, error: `base does not resolve to a commit: ${base}`, logPath: ctx.log.path }
  }

  if (existsSync(directory)) {
    return {
      ok: false,
      error: `worktree directory already exists but is not registered: ${directory}. Run worktree(action="abort", id="${id}") to clean it up.`,
      logPath: ctx.log.path,
    }
  }

  await ensureExcluded(ctx, root)
  mkdirSync(path.dirname(directory), { recursive: true })

  // Reuse an orphaned branch (previous crash after `worktree add` failed): the
  // branch holds the work and a fresh branch would strand it.
  const steps: WorktreeStep[] = (await branchExists(ctx, root, branch))
    ? [
        {
          cwd: "root",
          args: ["worktree", "add", directory, branch],
          description: "Присоединение worktree к существующей ветке",
        },
        {
          cwd: "root",
          args: ["config", `branch.${branch}.${BASE_CONFIG_KEY}`, base],
          description: "Запись базовой ветки",
        },
      ]
    : planCreate({ root, id, base, ...(baseSha ? { baseSha } : {}) }).steps.map((step) => ({
        ...step,
        description: step.args[0] === "worktree" ? "Создание worktree" : "Запись базовой ветки",
      }))

  for (const step of steps) {
    const cwd = step.cwd === "root" ? root : directory
    const result = await git(ctx, cwd, step.args, step.description)
    if (!result.ok) {
      return {
        ok: false,
        error: `${step.description}: ${failure(result, "git failed")}`,
        logPath: ctx.log.path,
        cancelled: result.cancelled,
        timedOut: result.timedOut,
      }
    }
  }

  clearWorkerSession(root, id)
  clearApproval(root, id)
  const linked = await linkTask(root, id, input.taskLink)
  return {
    ok: true,
    info: { id, directory, branch, base },
    created: true,
    logPath: ctx.log.path,
    sandbox: sandbox.record,
    ...(warnings.length ? { warnings } : {}),
    ...linked,
  }
}

/**
 * Open (or reuse) the single NUTAUSIK task for this roadmap item. Failure is a
 * warning: a memory outage must not strand valid code work, and the drift
 * detector reports the missing link afterwards.
 */
async function linkTask(
  root: string,
  id: string,
  send: TaskLinkSender | undefined,
): Promise<{ task?: LinkedTaskSummary; warnings?: string[] }> {
  try {
    const linked = await ensureLinkedTask({ root, featureId: id, ...(send ? { send } : {}) })
    if (linked.ok && !linked.skipped) return { task: linked.task }
    if (!linked.ok) return { warnings: [linked.warning] }
    return {}
  } catch (error) {
    return { warnings: [`NUTAUSIK task link failed for roadmap item '${id}': ${String(error)}`] }
  }
}

/** Commit the trunk's roadmap-doc changes so the rebase has a clean history. */
async function commitTrunkDocs(
  ctx: Ctx,
  message = "docs(roadmap): record stage metadata",
  metadata?: RoadmapMetadataConfig,
): Promise<{ ok: true; committed: boolean; warnings: string[] } | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }> {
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

/**
 * Level-A targeted audit: after a merge, run the roadmap verifier scoped to the
 * files that merge changed. It is a cheap early signal, not the final gate —
 * the whole-roadmap audit (level B) still runs after the batch. A failure here
 * means a done feature regressed, so the merge must not be marked done.
 */
async function runLevelAAudit(
  ctx: Ctx,
  onto: string,
  tip: string,
): Promise<{ ran: boolean; ok: boolean; files: string[]; output: string; cancelled?: boolean; timedOut?: boolean }> {
  const root = ctx.root
  const verifier = path.join(root, "scripts", "verify-roadmap.ts")
  if (!existsSync(verifier)) return { ran: false, ok: true, files: [], output: "" }
  const diff = await git(ctx, root, ["diff", "--name-only", onto, tip], "Изменённые файлы", { quiet: true })
  const files = diff.ok ? diff.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : []
  if (files.length === 0) return { ran: false, ok: true, files: [], output: "" }

  const flag = `--changed=${files.join(",")}`
  const result = await runCommand({
    cwd: root,
    argv: ["bun", "run", "scripts/verify-roadmap.ts", flag],
    stepKey: "audit",
    step: "Проверка регрессий (level A)",
    timeoutMs: ctx.timeouts.verifyTimeoutMs,
    stallMs: ctx.timeouts.stallMs,
    signal: ctx.signal,
    onProgress: ctx.onProgress,
    log: ctx.log,
    item: ctx.item,
    environmentRoot: ctx.root,
    ...(ctx.metrics ? { metrics: ctx.metrics } : {}),
    ...(ctx.governor ? { governor: ctx.governor } : {}),
    governorLimits: ctx.governorLimits,
  })
  const output = `${result.stdout}${result.stderr}`.trim()
  return {
    ran: true,
    ok: result.ok,
    files,
    output,
    ...(result.cancelled ? { cancelled: true } : {}),
    ...(result.timedOut ? { timedOut: true } : {}),
  }
}

/**
 * The required audit diff for one merge.
 *
 * The gate inspects exactly the files this merge brings in (trunk HEAD vs the
 * branch tip) and judges them against the TRUNK's baseline: a branch must not
 * be able to accept its own defect and pass. Two implementations, one contract:
 *
 * - `scripts/audit-ci.ts` when the repository ships it — the same entry point CI
 *   runs, streamed through the worktree runner with the verify timeout;
 * - an in-process `runMergeGate` otherwise, so a repository that tracks an audit
 *   baseline is gated even before it adds the CI script.
 *
 * A repository with neither an audit script nor a tracked baseline has not
 * adopted the audit; the gate reports `ran: false` instead of inventing a rule.
 */
async function runMergeGateAudit(
  ctx: Ctx,
  input: { trunkRoot: string; tree: string; files: string[] },
): Promise<{
  ran: boolean
  ok: boolean
  exitCode?: number
  output: string
  /** The exact command that re-runs this gate for the same files. */
  command: string
  cancelled?: boolean
  timedOut?: boolean
}> {
  if (input.files.length === 0) return { ran: false, ok: true, output: "no changed file", command: "" }
  // Loaded on demand: the audit stack (tree-sitter, language packs) must not be
  // part of every roadmap operation, only of a merge.
  const { mergeGateScriptArgs, mergeGateScriptPath, runMergeGate } = await import("@/nocowboy/audit/merge-gate")
  const trunkBaseline = path.join(input.trunkRoot, AUDIT_BASELINES.workflow)
  const treeBaseline = path.join(input.tree, AUDIT_BASELINES.workflow)
  const script = mergeGateScriptPath(input.tree) ?? mergeGateScriptPath(input.trunkRoot)
  const adopted = script !== undefined || existsSync(trunkBaseline) || existsSync(treeBaseline)
  if (!adopted) {
    return { ran: false, ok: true, output: "repository has no audit baseline or audit-ci script", command: "" }
  }
  // The trunk baseline is authoritative: a branch must not be able to accept
  // its own defect. The one exception is the merge that introduces the baseline
  // — the trunk does not have one yet, so the branch's file is the only
  // reference; completion-audit re-checks the merged trunk against it afterwards.
  const analysisBaseline = existsSync(trunkBaseline) ? trunkBaseline : treeBaseline

  if (script) {
    const argv = [
      "bun",
      script,
      ...mergeGateScriptArgs({
        root: input.tree,
        changed: input.files,
        baselinePath: analysisBaseline,
      }),
    ]
    const result = await runCommand({
      cwd: input.trunkRoot,
      argv,
      stepKey: "audit-gate",
      step: "Аудит изменений (audit diff)",
      timeoutMs: ctx.timeouts.verifyTimeoutMs,
      stallMs: ctx.timeouts.stallMs,
      signal: ctx.signal,
      onProgress: ctx.onProgress,
      log: ctx.log,
      item: ctx.item,
      environmentRoot: ctx.root,
      ...(ctx.metrics ? { metrics: ctx.metrics } : {}),
      ...(ctx.governor ? { governor: ctx.governor } : {}),
      governorLimits: ctx.governorLimits,
    })
    return {
      ran: true,
      ok: result.ok,
      ...(result.code !== null ? { exitCode: result.code } : {}),
      output: `${result.stdout}${result.stderr}`.trim(),
      command: [argv[0], argv[1], ...argv.slice(2).map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))].join(" "),
      ...(result.cancelled ? { cancelled: true } : {}),
      ...(result.timedOut ? { timedOut: true } : {}),
    }
  }

  const result = await runMergeGate({
    root: input.tree,
    mode: "diff",
    changed: input.files,
    baselinePath: analysisBaseline,
  })
  return {
    ran: true,
    ok: result.ok,
    exitCode: result.exitCode,
    output: result.text,
    command: `nocowboy audit diff --root ${input.tree} --changed=${input.files.join(",")}`,
  }
}

/** Abort a rebase or merge left running by a killed git process. */
async function recoverInterrupted(ctx: Ctx, directory: string, wasRebase: boolean): Promise<string[]> {
  const warnings: string[] = []
  // Recovery must not inherit the aborted signal or the UI callback: it runs
  // precisely because the user cancelled.
  const recovery: Ctx = { ...ctx, signal: undefined, onProgress: undefined }
  ctx.log.write("[recovery] cleaning up an interrupted git operation")

  if (wasRebase) {
    const aborted = await git(recovery, directory, ["rebase", "--abort"], "Отмена незавершённого rebase", { quiet: true, timeoutMs: 15_000 })
    if (!aborted.ok && !/no rebase in progress|no rebase/i.test(`${aborted.stdout}\n${aborted.stderr}`)) {
      warnings.push(`не удалось отменить незавершённый rebase: ${failure(aborted, "unknown error")}`)
    }
  } else {
    const merging = await git(recovery, directory, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], "Проверка MERGE_HEAD", {
      quiet: true,
      timeoutMs: 15_000,
    })
    if (merging.ok) {
      const aborted = await git(recovery, directory, ["merge", "--abort"], "Отмена незавершённого merge", { quiet: true, timeoutMs: 15_000 })
      if (!aborted.ok) warnings.push(`не удалось отменить незавершённый merge: ${failure(aborted, "unknown error")}`)
    }
  }
  return warnings
}

/** A shallow copy of a feature with its verify paths moved through the stage's rename map. */
function featureWithRenamedVerify(feature: unknown, renames: Map<string, string>): unknown {
  if (!feature || typeof feature !== "object" || renames.size === 0) return feature
  const row = feature as { verify?: unknown }
  if (!Array.isArray(row.verify)) return feature
  const verify = row.verify.map((entry) => {
    if (typeof entry === "string") {
      let command = entry
      for (const [from, to] of renames) command = command.split(from).join(to)
      return command
    }
    if (!entry || typeof entry !== "object") return entry
    const item = { ...(entry as Record<string, unknown>) }
    if (typeof item.path === "string") {
      const next = rewriteVerifyPath(item.path, renames)
      if (next) item.path = next
    }
    if (item.type === "cmd" && typeof item.command === "string") {
      let command = item.command
      for (const [from, to] of renames) command = command.split(from).join(to)
      item.command = command
    }
    return item
  })
  return { ...(feature as Record<string, unknown>), verify }
}

// ── Metrics-instrumented public entry points ───────────────────────────────
//
// Phase boundaries are exactly these operations, so the wrappers record them in
// one place instead of scattering telemetry through the transaction code. The
// sink is failure-isolated and optional; without a roadmap goal nothing is
// written and behaviour is unchanged.

export async function start(input: StartInput & WorktreeRunOptions): Promise<StartResult> {
  const result = await startInternal(input)
  if (result.ok) {
    input.metrics?.record({ item: result.info.id, phase: "claimed", state: "done" })
    input.metrics?.record({ item: result.info.id, phase: "worker", state: "running" })
  }
  return result
}

export async function review(input: { root: string; id: string } & WorktreeRunOptions): Promise<ReviewResult> {
  const result = await reviewInternal(input)
  if (result.ok) {
    const item = normalizeID(input.id) ?? input.id
    input.metrics?.record({ item, phase: "worker", state: "done", status: "in_review" })
    input.metrics?.record({ item, phase: "review", state: "running", status: "in_review" })
  }
  return result
}

export async function approve(input: { root: string; id: string } & WorktreeRunOptions): Promise<ApproveResult> {
  const result = await approveInternal(input)
  if (result.ok) {
    const item = normalizeID(input.id) ?? input.id
    input.metrics?.record({ item, phase: "review", state: "done", status: "in_review" })
    input.metrics?.record({ item, phase: "approve", state: "done", status: "in_review" })
  }
  return result
}


export interface ReviewResult {
  ok: boolean
  changed: boolean
  warnings: string[]
  error?: string
  logPath?: string
}

/**
 * Move a roadmap item into in_review before the reviewer runs.
 *
 * This is the review gate: finish refuses an item that was never marked
 * in_review, so the reviewer stage is visible in the roadmap and in the TUI.
 *
 * The worktree is rebased onto the trunk RIGHT HERE, before the reviewer looks
 * at it. That is what makes `review.reviewed_tree === verify.tree === merge
 * tree` possible: the reviewer sees the content the merge will land, not an
 * older base that the trunk has since moved past. A conflict surfaces now,
 * before review, instead of at merge time.
 */
async function reviewInternal(input: { root: string; id: string } & WorktreeRunOptions): Promise<ReviewResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, changed: false, warnings: [], error: "invalid task id: " + JSON.stringify(input.id) }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, changed: false, warnings: [], error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const directory = worktreePath(root, id)
  const warnings: string[] = []

  if (existsSync(directory)) {
    const recorded = await baseFor(ctx, root, taskBranch(id))
    const branchNow = await currentBranch(ctx, root)
    const guard = await humanBacklogGuard(ctx, directory, recorded ?? branchNow)
    if (!guard.ok) return { ok: false, changed: false, warnings: [], error: guard.error, logPath: ctx.log.path }
    const work = await commitWorktree(ctx, directory, id)
    if (!work.ok) return { ok: false, changed: false, warnings: [], error: work.error, logPath: ctx.log.path }
  }

  const marked = markFeatureInReview(root, id)
  if (!marked.ok) return { ok: false, changed: false, warnings: marked.warnings, error: marked.error, logPath: ctx.log.path }
  const docs = await commitTrunkDocs(ctx, marked.changed ? `docs(roadmap): move ${id} to review` : undefined, input.roadmap)
  if (!docs.ok) return { ok: false, changed: marked.changed, warnings: [], error: docs.error, logPath: ctx.log.path }
  warnings.push(...marked.warnings, ...docs.warnings)

  if (existsSync(directory)) {
    const head = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
    if (!head.ok) return { ok: false, changed: marked.changed, warnings, error: failure(head, "failed to resolve trunk HEAD"), logPath: ctx.log.path }
    const rebased = await git(ctx, directory, ["rebase", head.stdout.trim()], "Rebase перед ревью")
    if (!rebased.ok) {
      const conflicts = conflictsFromOutput(`${rebased.stdout}\n${rebased.stderr}`)
      warnings.push(...(await recoverInterrupted(ctx, directory, true)))
      return {
        ok: false,
        changed: marked.changed,
        warnings,
        error: [
          rebased.timedOut
            ? failure(rebased, "rebase before review timed out")
            : rebased.cancelled
              ? "Операция отменена во время rebase перед ревью. Worktree и ветка сохранены."
              : `rebase before review failed; resolve the conflict inside ${directory}, then run review again.`,
          ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : []),
        ].join("\n"),
        logPath: ctx.log.path,
      }
    }
  }
  return { ok: true, changed: marked.changed, warnings, logPath: ctx.log.path }
}

export interface ApproveResult {
  ok: boolean
  changed: boolean
  error?: string
  logPath?: string
}

/** The tree the worktree content produces, including uncommitted work. */
function cleanWorktreeTree(root: string, id: string): { ok: true; tree: string } | { ok: false; error: string } {
  return worktreeTree(worktreePath(root, id))
}

/**
 * The review gate shared by `approve` and `finish`.
 *
 * The artifact is the reviewer's structured verdict, not the existence of a
 * reviewer session: a REJECTED, missing, self-review or stale verdict must not
 * merge code. "Current" means the verdict's `reviewed_tree` equals the worktree
 * HEAD tree right now — if the worker changed anything after review, the
 * reviewer saw different code and the verdict is stale.
 */
function reviewGate(root: string, id: string): { ok: true; review: ReviewSection } | { ok: false; error: string } {
  const staged = readReviewSection(root, id)
  if (!staged.ok) return { ok: false, error: staged.error }
  const approval = validateReviewForApproval(staged.section)
  if (!approval.ok) return { ok: false, error: approval.error }
  const current = cleanWorktreeTree(root, id)
  if (!current.ok) return { ok: false, error: current.error }
  if (staged.section.reviewed_tree !== current.tree) {
    return {
      ok: false,
      error: [
        `stale review: the reviewer covered tree ${staged.section.reviewed_tree.slice(0, 12)}, but the worktree is now at ${current.tree.slice(0, 12)}.`,
        "Re-run the reviewer on the current tree; an approval for other code must not merge.",
      ].join("\n"),
    }
  }
  // The evidence chain is re-validated against the CURRENT paths, not just the
  // paths the reviewer saw: a hand-written staging file (or a path added after
  // review) must not slip past a required domain check. The queue and finish
  // both go through this gate, so an incomplete chain never starts a merge.
  const changed = changedPathsSince(worktreePath(root, id), root)
  if (!changed.ok) return { ok: false, error: `incomplete evidence chain: ${changed.error}` }
  const required = requiredDomainChecks(changed.paths)
  const coverage = validateDomainChecks(staged.section.checks, required)
  if (!coverage.ok) {
    return {
      ok: false,
      error: [
        `incomplete evidence chain: ${coverage.error}`,
        "The approval must cover every domain check the changed paths require; re-run the reviewer on the current tree.",
      ].join("\n"),
    }
  }
  return { ok: true, review: staged.section }
}

/**
 * The reviewer's verdict for the CURRENT worktree tree, exposed for the
 * auto-merge queue.
 *
 * `finish` consumes the same gate; the queue needs it BEFORE it takes the
 * merge lock so a stale/stale-verdict item is rejected without touching the
 * trunk and without blocking the items behind it.
 */
export function currentReview(
  root: string,
  id: string,
): { ok: true; review: ReviewSection } | { ok: false; error: string } {
  const normalized = normalizeID(id)
  if (!normalized) return { ok: false, error: `invalid task id: ${JSON.stringify(id)}` }
  return reviewGate(root, normalized)
}

/**
 * Record the reviewer's APPROVED verdict and hand the merge to the harness.
 *
 * `review` happens BEFORE the reviewer (so the ticket is visibly in_review).
 * `approve` is the deterministic artifact AFTER the reviewer passed: the
 * harness sees it at the next step boundary and runs `finish` itself. It
 * refuses a REJECTED/missing/stale/self-review verdict; it never trusts a
 * session merely existing.
 */
async function approveInternal(input: { root: string; id: string } & WorktreeRunOptions): Promise<ApproveResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, changed: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, changed: false, error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const status = readFeatureStatus(root, id)
  if (status && status !== REVIEW_STATUS && status !== MERGED_STATUS && status !== "done") {
    return {
      ok: false,
      changed: false,
      error: `"${id}" is ${status}, not in_review: spawn the reviewer, then call review before approving.`,
      logPath: ctx.log.path,
    }
  }
  if (status === MERGED_STATUS || status === "done") return { ok: true, changed: false, logPath: ctx.log.path }
  if (!existsSync(worktreePath(root, id))) {
    return {
      ok: false,
      changed: false,
      error: `no worktree for "${id}"; start and review it before approving.`,
      logPath: ctx.log.path,
    }
  }
  const gate = reviewGate(root, id)
  if (!gate.ok) return { ok: false, changed: false, error: gate.error, logPath: ctx.log.path }
  recordApproval(root, id)
  return { ok: true, changed: true, logPath: ctx.log.path }
}

/** Commit the worktree's pending work; shared by finish and the merge queue. */
async function commitWorktree(
  ctx: Ctx,
  directory: string,
  id: string,
  message?: string,
): Promise<{ ok: true; committed: boolean } | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }> {
  const status = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "Состояние worktree", { quiet: true })
  if (!status.ok) {
    return { ok: false, error: failure(status, "failed to read worktree status"), cancelled: status.cancelled, timedOut: status.timedOut }
  }
  if (!status.stdout) return { ok: true, committed: false }
  const add = await git(ctx, directory, ["add", "-A"], "Подготовка изменений")
  if (!add.ok) {
    return { ok: false, error: failure(add, "failed to stage task work"), cancelled: add.cancelled, timedOut: add.timedOut }
  }
  // `--no-verify`: the repository pre-commit chain (typecheck, ratchet, i18n
  // tests, roadmap verify) is exactly the silent multi-minute block users
  // experienced. `verify` below is the explicit, streamed, timed gate, and the
  // post-merge audit verifies the result.
  const commitMessage = message?.trim() || `task(${id}): apply roadmap stage`
  const commit = await git(ctx, directory, ["commit", "--no-verify", "-m", commitMessage], "Коммит работы stage")
  if (!commit.ok) {
    return { ok: false, error: failure(commit, "failed to commit task work"), cancelled: commit.cancelled, timedOut: commit.timedOut }
  }
  return { ok: true, committed: true }
}

/**
 * The finish gate: the ticket must have gone through its own review, and the
 * reviewer's structured verdict must still describe the current tree. in_review
 * is written by worktree(action="review") before the reviewer runs; merged is
 * only a retry after a crash that landed the merge. Finishing a planned or
 * in_progress ticket would merge code nobody reviewed.
 */
function finishGate(root: string, id: string): { ok: true; review: ReviewSection } | { ok: false; error: string } {
  const roadmapPath = path.join(root, "docs", "roadmap.json")
  const currentStatus = existsSync(roadmapPath) ? readFeatureStatus(root, id) : undefined
  if (
    currentStatus &&
    currentStatus !== REVIEW_STATUS &&
    currentStatus !== MERGED_STATUS &&
    currentStatus !== "done"
  ) {
    return {
      ok: false,
      error: [
        '"' + id + '" is ' + currentStatus + ', not in_review: the ticket has not passed its own review.',
        'Spawn the reviewer with directory="<worktree>" and, once it passes, call worktree(action="review", id="<item>") before finish.',
        'The worktree and branch were kept; the trunk was not changed.',
      ].join("\n"),
    }
  }
  return reviewGate(root, id)
}

/**
 * Finish a task worktree: commit its work, commit roadmap metadata in the trunk,
 * rebase onto the trunk's current HEAD, fast-forward merge, then remove the
 * worktree and branch. A conflict leaves everything in place and returns the
 * conflicted files.
 *
 * The order of the steps lives in `runFinish`; this function only binds the
 * module's helpers as the pipeline's dependencies.
 */
async function finishInternal(input: FinishInput): Promise<FinishResult> {
  return runFinish(input, finishDeps)
}

const finishDeps: FinishDeps = {
  commitWorktree,
  finishGate,
  commitTrunkDocs,
  humanBacklogGuard,
  resolveSandboxForFinish,
  sandboxSection,
  runMergeGateAudit,
  recoverInterrupted,
  runVerify,
  featureWithRenamedVerify,
  runLevelAAudit,
}

export type FinishQueueInput = {
  root: string
  /** Branch ids in merge-queue order. */
  ids: string[]
  message?: string
  /** Commands the rebase STACK must pass before any branch merges. */
  verify?: string[]
  /**
   * Queue semantics for a single id: after a CLEAN rebase onto a trunk that
   * moved since the review, re-anchor the APPROVED verdict to the tree that
   * will merge (the branch's own patch is preserved). The plain single-item
   * `finish` path stays strict — it never re-anchors, so a code drift there
   * still requires a re-review. The auto-merge queue sets this: two approved
   * items merge serially even when the second was reviewed before the first
   * landed.
   */
  reanchor?: boolean
  /**
   * Batch-review seam. The queue calls it with the items of a verified stack
   * and the one-hop import neighbours it already computed for the touch map,
   * before the first branch merges. A refusal (blocking cross-item finding, or
   * an `unchecked` review) stops the queue with the trunk untouched. Omitted
   * means no semantic gate — the deterministic stack verifier still applies.
   */
  batchReview?: BatchReviewGate
} & WorktreeRunOptions

export interface QueueFailureReport {
  id: string
  /** Raw verifier output that isolated this branch. */
  output: string
  /** The `FAIL <id>` block remediation parses. */
  report: string
}

export interface FinishQueueResult {
  ok: boolean
  merged: string[]
  failed: QueueFailureReport[]
  conflicts: string[]
  /** Verifier runs spent on this queue (stack check + bisection + re-check). */
  runs: number
  /** Verifier runs spent inside bisection alone (the O(log N) cost). */
  bisectionRuns: number
  /**
   * The stack verifier the queue resolved from the items themselves (project
   * override first, then each item's own directives). Absent for the single
   * delegated `finish` path; never empty for a stack run.
   */
  stackVerify?: string[]
  /** True when one id was given: finish ran exactly as before. */
  single: boolean
  /** The trunk commit a single-branch queue landed (the merge proof's HEAD). */
  sha?: string
  /** Merge gate of a single-branch queue, exactly as `finish` reported it. */
  audit?: MergeAudit
  /**
   * The deterministic touch map of the batch: which items ran/merged in which
   * window and the exact overlap that forced a split. Also the 1.27.0
   * `batch-review` interaction surface (single source, no second heuristic).
   */
  interaction?: InteractionSurface
  /** The last batch-review verdict of this queue run, when a seam was supplied. */
  batchReview?: BatchReviewVerdict
  error?: string
  cancelled?: boolean
  timedOut?: boolean
  worktreeKept?: boolean
  logPath?: string
}

type StackPreparation =
  | { ok: true; directories: Map<string, string>; trees: Map<string, string> }
  | {
      ok: false
      error: string
      conflicts?: string[]
      cancelled?: boolean
      timedOut?: boolean
      directories: Map<string, string>
      trees: Map<string, string>
    }

/**
 * Rebuild the rebase stack for `ids` on the trunk's current HEAD.
 *
 * Every branch is reset to the tip it had when the queue started, then rebased
 * onto the previous branch in the stack. The reset is what keeps a later round
 * honest: a branch was rebased onto a branch that has since been isolated as
 * failing, and without the reset its history would drag that failing commit
 * back in through the next rebase.
 */
async function prepareStack(
  ctx: Ctx,
  root: string,
  ids: string[],
  originalTips: Map<string, string>,
  message?: string,
): Promise<StackPreparation> {
  const directories = new Map<string, string>()
  const trees = new Map<string, string>()
  for (const id of ids) directories.set(id, worktreePath(root, id))

  const head = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  if (!head.ok) return { ok: false, error: failure(head, "failed to resolve the trunk HEAD"), directories, trees }
  let onto = head.stdout.trim()

  // A stack build that fails halfway must not leave already-rebased branches on
  // a stack that will never merge: their worktrees would then differ from the
  // trees their reviewers approved, and the next queue attempt would refuse
  // them as stale before it could rebuild anything. Restore every branch this
  // call already rebased to the tip it had when the round started.
  const rebasedIDs: string[] = []
  const fail = async (result: {
    error: string
    conflicts?: string[]
    cancelled?: boolean
    timedOut?: boolean
  }): Promise<StackPreparation> => {
    const warnings: string[] = []
    for (const id of rebasedIDs) {
      const original = originalTips.get(id)
      if (!original) continue
      const directory = worktreePath(root, id)
      const reset = await git(ctx, directory, ["reset", "--hard", original], `Восстановление ${id} после неудачного стека`, {
        quiet: true,
      })
      if (!reset.ok) warnings.push(`could not restore "${id}" to its queued tip: ${failure(reset, "git reset failed")}`)
    }
    return {
      ok: false,
      ...result,
      ...(warnings.length ? { error: [result.error, "", "warnings:", ...warnings.map((item) => `  ${item}`)].join("\n") } : {}),
      directories,
      trees,
    }
  }

  for (const id of ids) {
    const directory = worktreePath(root, id)
    if (!existsSync(directory)) {
      return fail({ error: `no worktree for "${id}" (${directory}); start it before queuing` })
    }
    const original = originalTips.get(id)
    if (original) {
      // The queue owns the branch while it runs. A dirty worktree at this point
      // means someone edited it mid-queue; resetting would destroy that work.
      const status = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "Состояние worktree", { quiet: true })
      if (!status.ok) {
        return fail({ error: failure(status, "failed to read worktree status"), cancelled: status.cancelled, timedOut: status.timedOut })
      }
      if (status.stdout) {
        return fail({
          error: `"${id}" changed while it was queued; commit or stash it in ${directory}, then run the queue again.`,
        })
      }
      const reset = await git(ctx, directory, ["reset", "--hard", original], `Восстановление ${id} перед стеком`, { quiet: true })
      if (!reset.ok) {
        return fail({ error: failure(reset, `could not restore ${id} to its queued tip`), cancelled: reset.cancelled, timedOut: reset.timedOut })
      }
    } else {
      const work = await commitWorktree(ctx, directory, id, message)
      if (!work.ok) {
        return fail({ error: work.error, cancelled: work.cancelled, timedOut: work.timedOut })
      }
      const queued = await git(ctx, directory, ["rev-parse", "HEAD"], `HEAD ${id}`, { quiet: true })
      if (!queued.ok) {
        return fail({ error: failure(queued, `failed to resolve the tip of "${id}"`), cancelled: queued.cancelled, timedOut: queued.timedOut })
      }
      originalTips.set(id, queued.stdout.trim())
    }

    emitStep(ctx, `stack:${id}`, `→ Rebase ${taskBranch(id)} на стек очереди`)
    const rebased = await git(ctx, directory, ["rebase", onto], `Rebase ${id} на стек`)
    if (!rebased.ok) {
      const conflicts = conflictsFromOutput(`${rebased.stdout}\n${rebased.stderr}`)
      const recovery = await recoverInterrupted(ctx, directory, true)
      return fail({
        error: [
          rebased.cancelled
            ? `Операция отменена во время rebase ${id}. Worktree и ветка сохранены.`
            : rebased.timedOut
              ? failure(rebased, `rebase ${id} timed out`)
              : `rebase of "${id}" onto the merge stack failed; resolve the conflict inside ${directory}, then run the queue again.`,
          ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : []),
          ...(recovery.length ? ["", "warnings:", ...recovery.map((item) => `  ${item}`)] : []),
        ].join("\n"),
        conflicts,
        cancelled: rebased.cancelled,
        timedOut: rebased.timedOut,
      })
    }

    rebasedIDs.push(id)
    const tip = await git(ctx, directory, ["rev-parse", "HEAD"], `HEAD ${id}`, { quiet: true })
    if (!tip.ok) {
      return fail({ error: failure(tip, `failed to resolve the rebased tip of "${id}"`), cancelled: tip.cancelled, timedOut: tip.timedOut })
    }
    onto = tip.stdout.trim()

    // The stack rebase added the previous branches' files to this worktree,
    // which changes its tree without changing the branch's own patch (a
    // conflict would have aborted above). The tree is recorded here; the
    // already-APPROVED verdict is re-anchored to it only AFTER the stack
    // verifier accepted the prefix (`finishQueue`), so a verdict is never
    // re-anchored to a tree that has not passed the gate. The single-item
    // `finish` path never re-anchors code drift.
    const stackTree = await git(ctx, directory, ["rev-parse", "HEAD^{tree}"], `Дерево ${id}`, { quiet: true })
    if (!stackTree.ok) {
      return fail({ error: failure(stackTree, `failed to resolve the stacked tree of "${id}"`), cancelled: stackTree.cancelled, timedOut: stackTree.timedOut })
    }
    trees.set(id, stackTree.stdout.trim())
  }

  return { ok: true, directories, trees }
}

/** Declared prerequisites of a roadmap feature (both spellings the roadmap reads). */
function declaredDependencies(feature: unknown): string[] {
  if (!feature || typeof feature !== "object") return []
  const item = feature as { depends_on?: unknown; dependsOn?: unknown }
  const raw = item.depends_on ?? item.dependsOn
  if (!Array.isArray(raw)) return []
  return raw.filter((dep): dep is string => typeof dep === "string" && dep.length > 0)
}

/** One item's reviewed state: its patch, changed paths and touched contracts. */
interface QueueItemChanges {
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
async function queueItemChanges(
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

/**
 * Assemble the batch-review items: the item's diff and changed files, its
 * declared zone/dependencies, its AC and verify directives, the findings its
 * own review recorded, and the contracts its diff touches. No model runs here;
 * this is the deterministic half of `batch-review`.
 */
function queueBatchItems(
  root: string,
  ids: string[],
  changes: Map<string, QueueItemChanges>,
): { ok: true; items: BatchReviewItem[] } | { ok: false; error: string } {
  const roadmap = readRoadmapMerged(root)
  const features = new Map<string, unknown>()
  for (const feature of roadmap.data?.features ?? []) {
    if (typeof feature?.id === "string") features.set(feature.id, feature)
  }
  const items: BatchReviewItem[] = []
  for (const id of ids) {
    const change = changes.get(id)
    if (!change) return { ok: false, error: `no diff was collected for "${id}"` }
    const feature = features.get(id)
    const record = feature && typeof feature === "object" ? (feature as Record<string, unknown>) : undefined
    const source = typeof record?.source === "string" ? record.source : undefined
    const acceptance = Array.isArray(record?.acceptance_criteria)
      ? (record.acceptance_criteria as unknown[]).filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      : []
    const compiled = compileVerify(feature)
    const verify = compiled.ok ? compiled.commands.map((command) => command.cmd) : []
    const review = readReviewSection(root, id)
    const firstPath = change.changed[0]
    const findings =
      review.ok && firstPath
        ? [
            ...review.section.ac
              .filter((entry) => entry.status !== "pass")
              .map((entry) => ({ path: firstPath, line: 1, message: `AC ${entry.id} (${entry.status}): ${entry.evidence}` })),
            ...review.section.checks
              .filter((entry) => entry.status !== "pass")
              .map((entry) => ({ path: firstPath, line: 1, message: `check ${entry.id} (${entry.status}): ${entry.evidence}` })),
          ]
        : []
    items.push({
      id,
      ...(typeof record?.title === "string" ? { title: record.title } : {}),
      changed: change.changed,
      declared: readDeclaredZone(root, source),
      dependsOn: declaredDependencies(feature),
      acceptanceCriteria: acceptance,
      verify,
      findings,
      diff: change.diff,
      contracts: change.contracts,
    })
  }
  return { ok: true, items }
}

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
async function queueTouchMap(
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
    const branch = taskBranch(id)
    let base = await baseShaFor(ctx, root, branch)
    if (!base) {
      const mergeBase = await git(ctx, root, ["merge-base", "HEAD", branch], "merge-base touch map", { quiet: true })
      if (!mergeBase.ok) {
        return { ok: false, error: `cannot compute the touch map for "${id}": ${failure(mergeBase, "merge-base failed")}` }
      }
      base = mergeBase.stdout.trim()
      if (!base) return { ok: false, error: `cannot compute the touch map for "${id}": the branch has no merge base` }
    }
    const diff = await git(
      ctx,
      root,
      ["diff", "--find-renames=40%", "--name-status", base, branch],
      "touch map diff",
      { quiet: true },
    )
    if (!diff.ok) return { ok: false, error: `cannot compute the touch map for "${id}": ${failure(diff, "git diff failed")}` }
    const changed = new Set<string>()
    for (const entry of parseNameStatus(diff.stdout)) {
      changed.add(entry.path)
      if (entry.from) changed.add(entry.from)
    }
    // A worker that has not committed yet still has its zone in the worktree.
    // `prepareStack` commits exactly this state, so the precheck must see it.
    const directory = worktreePath(root, id)
    const status = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "touch map status", { quiet: true })
    if (!status.ok) return { ok: false, error: `cannot compute the touch map for "${id}": ${failure(status, "git status failed")}` }
    for (const entry of parseStatus(status.stdout)) {
      changed.add(entry.path)
      if (entry.from) changed.add(entry.from)
    }
    const feature = features.get(id)
    const source = feature && typeof feature === "object" && typeof (feature as { source?: unknown }).source === "string"
      ? (feature as { source: string }).source
      : undefined
    items.push({ id, changed: [...changed], declared: readDeclaredZone(root, source), dependsOn: declaredDependencies(feature) })
    allChanged.push(...changed)
  }
  const neighbors = importNeighbors(root, allChanged)
  return { ok: true, map: buildTouchMap({ items, neighbors, width: ids.length }), neighbors }
}

/** Finish with per-item merge metrics. The wrapper owns the merge span. */
export async function finish(input: FinishInput): Promise<FinishResult> {
  const item = normalizeID(input.id)
  if (!item) return finishInternal(input)
  const metrics = input.metrics
  if (metrics) metrics.record({ item, phase: "merge", state: "running", incrementAttempt: true })
  let result: FinishResult
  try {
    // One trunk writer: the whole commit/rebase/merge/metadata transaction is
    // serialized across runner processes, so two finishes cannot interleave
    // their read-modify-write of docs/roadmap.json.
    // A merge waits for a foreign merge/verify section, which can run for
    // minutes: the long wait is this call site's decision, not the default.
    result = await withTrunkLock(input.root, () => finishInternal(input), {
      timeoutMs: FOREIGN_SECTION_WAIT_MS,
    })
  } finally {
    // The e2e lease is scratch state: it must not survive a finish, merge,
    // conflict or cancellation and leak ports/temp databases into the next run.
    cleanupEnvironmentForItem(item)
  }
  if (metrics) {
    if (result.ok) {
      metrics.record({ item, phase: "merge", state: "done", status: "merged", blockedReason: null })
      metrics.complete({ item, status: "merged" })
    } else {
      // Classify, never persist the raw error: a verification failure carries
      // verifier output, and metrics must not become a secret/PII leak.
      const reason = result.cancelled
        ? "merge cancelled"
        : result.timedOut
          ? "merge timed out"
          : result.conflicts && result.conflicts.length > 0
            ? "merge conflict"
            : result.auditGate && result.auditGate.ran && !result.auditGate.ok
              ? "audit diff gate failed"
              : /verification failed/i.test(result.error)
                ? "verification failed"
                : "merge failed"
      metrics.record({
        item,
        phase: "merge",
        state: "failed",
        status: "in_progress",
        blockedReason: reason,
      })
    }
  }
  return result
}

/**
 * Finish a batch as a merge queue.
 *
 * One id is delegated to `finish` unchanged — the queue must not alter the
 * single-branch behaviour every existing caller depends on. Several ids are
 * verified as one rebase stack; a red stack is bisected to the minimal failing
 * branch, the green branches merge in queue order, and the failing one is
 * reported as `FAIL <id>` with the verifier's output.
 */
/** The roadmap evidence for a gate verdict (or an explicit no-gate waiver). */
function batchEvidenceFrom(verdict: BatchReviewVerdict | undefined): FeatureReviewBatch {
  const at = new Date().toISOString()
  return verdict
    ? {
        status: verdict.status,
        reason: verdict.reason,
        ...(verdict.batchId ? { batchId: verdict.batchId } : {}),
        ...(verdict.ruleVersion ? { ruleVersion: verdict.ruleVersion } : {}),
        at,
      }
    : {
        status: "waived",
        reason: "merged without a batch-review gate configured for this merge",
        at,
      }
}

export async function finishQueue(input: FinishQueueInput): Promise<FinishQueueResult> {
  // The stack and the single-branch delegation share one trunk section: a
  // second runner must not merge into the middle of this stack.
  return withTrunkLock(input.root, () => finishQueueUnlocked(input), {
    timeoutMs: FOREIGN_SECTION_WAIT_MS,
  })
}

async function finishQueueUnlocked(input: FinishQueueInput): Promise<FinishQueueResult> {
  const { root: inputRoot, ids: rawIds, message, verify: commands, reanchor, batchReview, ...options } = input
  const ids: string[] = []
  for (const raw of rawIds ?? []) {
    const id = normalizeID(raw)
    if (!id) {
      return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: false, error: `invalid task id: ${JSON.stringify(raw)}` }
    }
    if (ids.includes(id)) {
      return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: false, error: `the queue lists "${id}" twice` }
    }
    ids.push(id)
  }
  if (ids.length === 0) {
    return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: false, error: "the merge queue is empty" }
  }

  if (ids.length === 1 && !reanchor) {
    // A batch of one has no cross-item surface, so this costs 0 LLM: the
    // interaction analysis records the skip ("batch has a single item"). It
    // still runs because completion-audit requires a recorded verdict for every
    // real merge, and because a blocked previous batch must stop this one too.
    const solo = ids[0]
    if (!solo) {
      return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: true, error: "the merge queue lost its only item" }
    }
    let soloReview: BatchReviewVerdict | undefined
    if (batchReview) {
      try {
        const verdict = await batchReview({ items: [{ id: solo, changed: [] }], batchId: solo })
        soloReview = verdict
        if (!verdict.consequence.allowMerge) {
          return {
            ok: false,
            merged: [],
            failed: [],
            conflicts: [],
            runs: 0,
            bisectionRuns: 0,
            single: true,
            error: renderBatchReviewVerdict(verdict),
            worktreeKept: true,
          }
        }
      } catch (error) {
        return {
          ok: false,
          merged: [],
          failed: [],
          conflicts: [],
          runs: 0,
          bisectionRuns: 0,
          single: true,
          error: `batch-review failed before the merge: ${error instanceof Error ? error.message : String(error)}`,
          worktreeKept: true,
        }
      }
    }
    const result = await finish({
      root: inputRoot,
      id: ids[0],
      message,
      batch: batchEvidenceFrom(soloReview),
      ...options,
    })
    if (result.ok) {
      return {
        ok: true,
        merged: [ids[0]],
        failed: [],
        conflicts: [],
        runs: 0,
        bisectionRuns: 0,
        single: true,
        sha: result.sha,
        audit: result.audit,
        ...(soloReview ? { batchReview: soloReview } : {}),
        logPath: result.logPath,
      }
    }
    return {
      ok: false,
      merged: [],
      failed: [],
      conflicts: result.conflicts ?? [],
      runs: 0,
      bisectionRuns: 0,
      single: true,
      error: result.error,
      cancelled: result.cancelled,
      timedOut: result.timedOut,
      worktreeKept: result.worktreeKept,
      ...(soloReview ? { batchReview: soloReview } : {}),
      logPath: result.logPath,
    }
  }

  const provisional = makeContext(inputRoot, options, "merge-queue", NOOP_LOG)
  const located = await locateRoot(provisional, inputRoot)
  if (!located.ok) {
    return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: false, error: located.error }
  }
  const root = located.root
  const ctx = makeContext(root, options, "merge-queue")
  const logPath = ctx.log.path

  const branchNow = await currentBranch(ctx, root)
  for (const id of ids) {
    const branch = taskBranch(id)
    const recorded = await baseFor(ctx, root, branch)
    if (recorded && branchNow !== recorded) {
      return {
        ok: false,
        merged: [],
        failed: [],
        conflicts: [],
        runs: 0,
        bisectionRuns: 0,
        single: false,
        error: `the main workspace is on "${branchNow ?? "detached HEAD"}", but "${id}" was based on "${recorded}". Switch back to "${recorded}" before running the queue.`,
        logPath,
      }
    }
    if (!existsSync(worktreePath(root, id))) {
      return {
        ok: false,
        merged: [],
        failed: [],
        conflicts: [],
        runs: 0,
        bisectionRuns: 0,
        single: false,
        error: `no worktree for "${id}" (${worktreePath(root, id)}); start it before queuing`,
        logPath,
      }
    }
    const gate = finishGate(root, id)
    if (!gate.ok) {
      return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: false, error: gate.error, worktreeKept: true, logPath }
    }
  }

  // The stack gate is the items' OWN verify directives, not a caller argument.
  // Resolve it before any git work: an item with no runnable proof, or a batch
  // whose resolved list is empty, is refused with the trunk, worktrees and
  // branches untouched. An unverified stack is never treated as green.
  const currentRoadmap = readRoadmapMerged(root)
  const stackFeatures = new Map<string, unknown>()
  for (const feature of currentRoadmap.data?.features ?? []) {
    if (feature && typeof feature.id === "string") stackFeatures.set(feature.id, feature)
  }
  const resolved = stackVerifyCommands({
    ids,
    features: stackFeatures,
    ...(commands ? { override: commands } : {}),
  })
  if (!resolved.ok) {
    return {
      ok: false,
      merged: [],
      failed: [],
      conflicts: [],
      runs: 0,
      bisectionRuns: 0,
      single: false,
      error: resolved.error,
      worktreeKept: true,
      logPath,
    }
  }

  // Deterministic precheck before touching the stack: every item's actual
  // changed paths (git diff) plus their one-hop import neighbours. Items that
  // share a file or a neighbour are placed in different parallel windows, so
  // the queue never verifies or merges them as one concurrent unit.
  const touch = await queueTouchMap(ctx, root, ids)
  if (!touch.ok) {
    return {
      ok: false,
      merged: [],
      failed: [],
      conflicts: [],
      runs: 0,
      bisectionRuns: 0,
      single: false,
      error: touch.error,
      worktreeKept: true,
      logPath,
    }
  }
  const interaction = interactionSurface(touch.map)
  // Persist for the next batch selection (the "previous touch map") and for
  // 1.27.0 batch-review. Best-effort: losing the state file degrades to no
  // previous zone, it never changes this queue's decision.
  writeTouchMapState(root, touch.map)
  if (interaction.windows.length > 1) {
    emitStep(ctx, "touch-map", `→ Очередь разведена по ${interaction.windows.length} окнам (пересечение файлов/соседей)`)
  }

  // The combined-diff input for batch-review is assembled before any merge: a
  // diff that cannot be read is a hard error here, not a silently unreviewed
  // stack. The review itself runs inside the queue, after the stack verified
  // green and before the first branch reaches the trunk.
  let batchReviewItems: BatchReviewItem[] = []
  let batchReviewVerdict: BatchReviewVerdict | undefined
  if (batchReview) {
    const collected = await queueItemChanges(ctx, root, ids)
    if (!collected.ok) {
      return {
        ok: false,
        merged: [],
        failed: [],
        conflicts: [],
        runs: 0,
        bisectionRuns: 0,
        single: false,
        error: collected.error,
        worktreeKept: true,
        logPath,
      }
    }
    const assembled = queueBatchItems(root, ids, collected.changes)
    if (!assembled.ok) {
      return {
        ok: false,
        merged: [],
        failed: [],
        conflicts: [],
        runs: 0,
        bisectionRuns: 0,
        single: false,
        error: assembled.error,
        worktreeKept: true,
        logPath,
      }
    }
    batchReviewItems = assembled.items
  }

  const originalTips = new Map<string, string>()
  let directories = new Map<string, string>()
  let stackedTrees = new Map<string, string>()

  const run = (window: string[]) =>
    runMergeQueue({
      ids: window,
      prepare: async (remaining): Promise<QueueStepOutcome> => {
        const prepared = await prepareStack(ctx, root, remaining, originalTips, message)
        directories = prepared.directories
        stackedTrees = prepared.trees
        if (prepared.ok) return { ok: true }
        return {
          ok: false,
          error: prepared.error,
          conflicts: prepared.conflicts,
          cancelled: prepared.cancelled,
          timedOut: prepared.timedOut,
        }
      },
      verify: async (prefix) => {
        const id = prefix[prefix.length - 1]
        const directory = directories.get(id)
        if (!directory) return { ok: false, output: `no prepared worktree for "${id}"` }
        // One run per prefix: the project verifier (when given) and every item
        // in the prefix, in queue order. A cross-item break shows up here and
        // prefix bisection attributes it to the first branch that cannot stack.
        const result = await runVerify(ctx, directory, stackCommandsFor(resolved, prefix).map((cmd) => ({ cmd })))
        if (!result.ok) {
          // A silent command (grep, test) still has to name itself as evidence:
          // an empty output falls back to the error, which names the directive.
          const output = result.output && result.output.trim() ? result.output : result.error
          return {
            ok: false,
            output,
            cancelled: result.cancelled,
            timedOut: result.timedOut,
          }
        }
        // The stack is green, so the tree that will merge is now proven. Only
        // HERE is the APPROVED verdict re-anchored to it — never before the
        // verifier accepted the prefix. A branch isolated as failing keeps its
        // pre-stack verdict and needs a fix plus a re-review.
        for (const member of prefix) {
          const tree = stackedTrees.get(member)
          if (!tree) return { ok: false, output: `no stacked tree for "${member}"` }
          const reanchored = reanchorReview(root, member, tree)
          if (!reanchored.ok) {
            return { ok: false, output: `cannot re-anchor the review of "${member}" onto the verified stack tree: ${reanchored.error}` }
          }
        }
        return { ok: true }
      },
      merge: async (id): Promise<QueueStepOutcome> => {
        const result = await finish({
          root,
          id,
          message,
          ...(batchReviewVerdict ? { batch: batchEvidenceFrom(batchReviewVerdict) } : {}),
          ...options,
        })
        if (result.ok) return { ok: true }
        return {
          ok: false,
          error: result.error,
          conflicts: result.conflicts,
          cancelled: result.cancelled,
          timedOut: result.timedOut,
        }
      },
      ...(batchReview
        ? {
            review: async (): Promise<QueueStepOutcome> => {
              // The queue runs one window at a time (shared-file items are
              // serialized), but batch-review is about the WHOLE batch: an item
              // in another window can still rename a contract this window uses.
              // So the first verified window reviews every item's diff once, and
              // later windows reuse that verdict instead of paying twice.
              if (batchReviewVerdict) {
                return batchReviewVerdict.consequence.allowMerge
                  ? { ok: true }
                  : { ok: false, error: renderBatchReviewVerdict(batchReviewVerdict) }
              }
              let verdict: BatchReviewVerdict
              try {
                verdict = await batchReview({ items: batchReviewItems, neighbors: touch.neighbors })
              } catch (error) {
                return {
                  ok: false,
                  error: `batch-review failed before the merge: ${error instanceof Error ? error.message : String(error)}`,
                }
              }
              batchReviewVerdict = verdict
              emitStep(
                ctx,
                "batch-review",
                `→ batch-review ${verdict.status.toUpperCase()} for ${batchReviewItems.length} item(s): ${verdict.reason}`,
              )
              if (!verdict.consequence.allowMerge) {
                return { ok: false, error: renderBatchReviewVerdict(verdict) }
              }
              return { ok: true }
            },
          }
        : {}),
    })

  const merged: string[] = []
  const failed: QueueFailureReport[] = []
  let runs = 0
  let bisectionRuns = 0
  let hardStop: { error: string; conflicts: string[]; cancelled: boolean; timedOut: boolean } | undefined

  // Windows run one after another: the next window rebases on the trunk the
  // previous one produced, which is exactly what keeps shared-file items from
  // merging in one blind parallel step. Within a window the queue still
  // bisects an isolated failure, so a red item cannot block its disjoint peers.
  for (const window of interaction.windows) {
    const outcome = await run(window)
    merged.push(...outcome.merged)
    failed.push(...outcome.failed.map((item) => ({ id: item.id, output: item.output, report: item.report })))
    runs += outcome.runs
    bisectionRuns += outcome.bisectionRuns
    if (outcome.error || outcome.conflicts.length > 0 || outcome.cancelled || outcome.timedOut) {
      hardStop = {
        error: outcome.error ?? "the merge queue stopped",
        conflicts: outcome.conflicts,
        cancelled: outcome.cancelled,
        timedOut: outcome.timedOut,
      }
      break
    }
  }

  emitStep(
    ctx,
    "queue",
    hardStop || failed.length > 0 ? `→ Очередь мержей остановлена` : `→ Очередь мержей: влито ${merged.length}`,
  )

  return {
    ok: !hardStop && failed.length === 0,
    merged,
    failed,
    conflicts: hardStop?.conflicts ?? [],
    runs,
    bisectionRuns,
    stackVerify: resolved.commands,
    single: false,
    interaction,
    ...(batchReviewVerdict ? { batchReview: batchReviewVerdict } : {}),
    ...(hardStop ? { error: hardStop.error } : {}),
    cancelled: hardStop?.cancelled ?? false,
    timedOut: hardStop?.timedOut ?? false,
    ...(hardStop ? { worktreeKept: true } : {}),
    logPath,
  }
}

async function abortInternal(
  input: { root: string; id: string; reason?: string; force?: boolean } & WorktreeRunOptions,
): Promise<AbortResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const info: TaskWorktreeInfo = { id, directory: worktreePath(root, id), branch: taskBranch(id) }
  const warnings: string[] = []
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  const registered = listed.ok
    ? taskWorktrees(root, parseWorktreeList(listed.stdout)).some((item) => item.id === id)
    : true
  if (!registered && existsSync(info.directory)) {
    // Crash between mkdir and `git worktree add` leaves a directory git does
    // not know about; `worktree remove` cannot clean it, so remove it directly.
    rmSync(info.directory, { recursive: true, force: true })
  }
  // Never silently destroy work someone prepared for a commit. The 2026-11-14
  // incident: a `git add`-ed stage was wiped by a force removal before anyone
  // noticed. Unstaged edits are reported (abort is still a discard); a STAGED
  // change needs an explicit `force`.
  if (registered && existsSync(info.directory)) {
    const dirty = await git(ctx, info.directory, ["status", "--porcelain"], "Проверка незакоммиченных изменений", {
      quiet: true,
      cleanup: true,
    })
    if (dirty.ok) {
      const entries = parseStatus(dirty.stdout)
      const staged = entries.filter((entry) => entry.code[0] !== " " && entry.code[0] !== "?")
      if (staged.length > 0 && input.force !== true) {
        return {
          ok: false,
          error: [
            `worktree "${info.directory}" has ${staged.length} staged change(s): ${staged.slice(0, 8).map((entry) => entry.path).join(", ")}`,
            "Commit them (or pass force=true to discard them deliberately) before aborting.",
          ].join("\n"),
          logPath: ctx.log.path,
        }
      }
      if (entries.length > 0) {
        warnings.push(
          `discarded uncommitted changes in ${info.directory}: ${entries.slice(0, 10).map((entry) => entry.path).join(", ")}`,
        )
      }
    } else {
      warnings.push(`could not inspect uncommitted changes before aborting: ${failure(dirty, "git status failed")}`)
    }
  }
  for (const step of planAbort({ root, id })) {
    const result = await git(ctx, root, step.args, step.args[0] === "worktree" ? "Удаление worktree" : "Удаление ветки", {
      cleanup: true,
    })
    if (result.ok) continue
    if (result.cancelled || result.timedOut) {
      warnings.push(`операция прервана (${result.kind === "timeout" ? "таймаут" : "отмена"}): ${step.description}`)
      return { ok: true, info, warnings, logPath: ctx.log.path, cancelled: result.cancelled || result.timedOut }
    }
    // A worktree that was never created and a branch that never existed are
    // already the desired state; anything else is reported.
    if (/not a working tree|No such file or directory|not found/i.test(`${result.stdout}\n${result.stderr}`)) continue
    if (step.args[0] === "branch" && /branch .* not found/i.test(`${result.stdout}\n${result.stderr}`)) continue
    warnings.push(`${step.description}: ${failure(result, "git failed")}`)
  }
  clearWorkerSession(root, input.id)
  clearApproval(root, input.id)
  const clearedSandbox = clearSandboxRecord(root, input.id)
  if (!clearedSandbox.ok) warnings.push(clearedSandbox.error)
  return { ok: true, info, warnings, logPath: ctx.log.path }
}

export async function abort(
  input: { root: string; id: string; reason?: string; force?: boolean } & WorktreeRunOptions,
): Promise<AbortResult> {
  const item = normalizeID(input.id)
  let result: AbortResult
  try {
    result = await abortInternal(input)
  } finally {
    if (item) cleanupEnvironmentForItem(item)
  }
  if (result.ok && !result.cancelled) {
    input.metrics?.complete({
      item: result.info.id,
      status: "abandoned",
      blockedReason: input.reason ?? "aborted before merge",
    })
  }
  return result
}

export interface ReconcileResult {
  ok: boolean
  /** Task branches already merged into the trunk whose feature is not merged/done. */
  unrecorded: string[]
  /** Items repaired to merged during this call. */
  repaired: string[]
  /** Falsely merged items re-entered the queue as planned during this call. */
  reverted: string[]
  /** Merged items whose merge proof (commit SHA) was recorded this call. */
  proven: string[]
  warnings: string[]
  error?: string
}

/**
 * Detect merged-but-unrecorded work.
 *
 * A crash after `git merge --ff-only` and before the roadmap metadata write
 * leaves the trunk with code the plan still calls `planned`. `finish` writes
 * `merged` after the merge, but a process kill, a manual merge, or an older
 * build can still produce this state. Reconciliation is deterministic: the
 * branch is an ancestor of HEAD, the branch name identifies the feature, and a
 * feature that is not merged/done is repaired to merged (never `done` — the
 * audit still has to accept it).
 */
export async function reconcile(
  input: { root: string; repair?: boolean } & WorktreeRunOptions,
): Promise<ReconcileResult> {
  try {
    // Reconciliation commits roadmap metadata to the trunk, so it is a trunk
    // writer like finish. It must not queue behind a long audit forever: status
    // stays useful and reports the skipped repair instead.
    return await withTrunkLock(input.root, () => reconcileUnlocked(input), { timeoutMs: 5_000 })
  } catch (error) {
    if (error instanceof LockTimeout) {
      return {
        ok: false,
        unrecorded: [],
        repaired: [],
        reverted: [],
        proven: [],
        warnings: [`reconcile skipped: the trunk writer is busy (${error.message})`],
      }
    }
    throw error
  }
}

async function reconcileUnlocked(
  input: { root: string; repair?: boolean } & WorktreeRunOptions,
): Promise<ReconcileResult> {
  const empty: ReconcileResult = { ok: false, unrecorded: [], repaired: [], reverted: [], proven: [], warnings: [] }
  const provisional = makeContext(input.root, input, "reconcile", NOOP_LOG)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ...empty, error: located.error }
  const root = located.root
  const ctx = makeContext(root, input, "reconcile", NOOP_LOG)

  const roadmap = readRoadmapMerged(root)
  if (!roadmap.data) return { ...empty, error: roadmap.error ?? "roadmap is not readable" }

  const refs = await git(
    ctx,
    root,
    ["for-each-ref", "--format=%(refname:short) %(objectname)", `refs/heads/${TASK_BRANCH_PREFIX}`],
    "Список task-веток",
    { quiet: true },
  )
  if (!refs.ok) return { ...empty, error: failure(refs, "failed to list task branches") }

  const features = roadmap.data.features ?? []
  const warnings: string[] = []
  const unrecorded: string[] = []
  const repaired: string[] = []
  const reverted: string[] = []
  const proven: string[] = []
  /**
   * Rebuild the proof for a merge that landed before `finish` could write the
   * artifact (crash between the ff-merge and the artifact write).
   *
   * Reconcile must not invent proof: it may only compose the artifact from the
   * reviewer's staged verdict and the verify result `finish` recorded for the
   * SAME tree. Without both, the merge stays unproven and the item is not moved.
   */
  const writeReconciledProof = async (
    id: string,
    branch: string,
    mergedSha: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const headResult = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
    const treeResult = await git(ctx, root, ["rev-parse", "HEAD^{tree}"], "Дерево trunk", { quiet: true })
    if (!headResult.ok || !treeResult.ok) {
      return { ok: false, error: failure(headResult.ok ? treeResult : headResult, "git rev-parse failed") }
    }
    const head = headResult.stdout.trim()
    const tree = treeResult.stdout.trim()
    const staged = readReviewSection(root, id)
    if (!staged.ok) return { ok: false, error: staged.error }
    const approval = validateReviewForApproval(staged.section)
    if (!approval.ok) return { ok: false, error: approval.error }
    if (staged.section.reviewed_tree !== tree) {
      return {
        ok: false,
        error: `the review covered tree ${staged.section.reviewed_tree.slice(0, 12)}, not the merged tree ${tree.slice(0, 12)}`,
      }
    }
    const verified = readVerifySection(root, id)
    if (!verified.ok) return { ok: false, error: verified.error }
    if (verified.section.tree !== tree) {
      return {
        ok: false,
        error: `verify ran on tree ${verified.section.tree.slice(0, 12)}, not the merged tree ${tree.slice(0, 12)}`,
      }
    }
    const sandbox = readSandboxRecord(root, id)
    if (!sandbox.ok) return { ok: false, error: `cannot reconstruct the merge proof: ${sandbox.error}` }
    const written = writeMergeArtifact(
      root,
      composeArtifact({
        feature: id,
        review: staged.section,
        verify: verified.section,
        merge: {
          branch,
          merged_sha: mergedSha,
          head,
          tree,
          at: new Date().toISOString(),
          checks: [
            { name: "branch-in-trunk-history", ok: true },
            { name: "branch-carries-own-commits", ok: true },
            { name: "proof-reconstructed-from-staging", ok: true },
          ],
        },
        sandbox: sandboxSection(sandbox.record),
      }),
    )
    return written.ok ? { ok: true } : { ok: false, error: written.error }
  }
  const revertMerge = async (id: string, reason: string): Promise<void> => {
    if (input.repair === false) {
      unrecorded.push(id)
      return
    }
    const result = markFeatureInProgress(root, id, reason)
    if (!result.ok) {
      warnings.push(`could not return "${id}" to in_progress: ${result.error ?? "unknown error"}`)
      return
    }
    if (result.changed) reverted.push(id)
  }
  for (const line of refs.stdout.split("\n").map((row) => row.trim()).filter(Boolean)) {
    const [branch, branchSha] = line.split(/\s+/)
    if (!branch || !branchSha) continue
    const id = branch.slice(TASK_BRANCH_PREFIX.length)
    if (!id) continue
    const feature = features.find((item) => item.id === id)
    const status = normalizeStatus(feature?.status)
    if (status && TERMINAL_STATUSES.has(status)) continue

    // `merge-base --is-ancestor` is true for a branch with no commits of its
    // own: a freshly started stage points at its base, which is already in
    // HEAD. Treating that as merged is how an interrupted run lost four
    // unfinished tickets — the work was still uncommitted in the worktree, the
    // branch had not moved off its base, and the restart's reconcile marked
    // all of them merged. A merge requires the branch to have contributed at
    // least one commit that is now in HEAD.
    const baseSha = await baseShaFor(ctx, root, branch)
    const own = baseSha
      ? await git(ctx, root, ["rev-list", "--count", `${baseSha}..${branch}`], "Счёт коммитов ветки", { quiet: true })
      : undefined
    const ownCount = own?.ok ? Number(own.stdout.trim()) : undefined

    // Reverse check: `merged` is a claim that this item's commit is in HEAD.
    // Prove it from the recorded merge SHA, or from a task branch that carries
    // its own commits and is an ancestor of HEAD. Anything else is a false
    // merge: return it to work instead of auditing an empty stage. A branch
    // already deleted by a successful `finish` is not in the loop — its
    // recorded SHA is the proof.
    if (status === MERGED_STATUS) {
      const rawSha = (feature as { review?: { merged_sha?: unknown } } | undefined)?.review?.merged_sha
      const recordedSha = typeof rawSha === "string" && rawSha.length > 0 ? rawSha : undefined
      if (recordedSha) {
        const proof = await git(
          ctx,
          root,
          ["merge-base", "--is-ancestor", recordedSha, "HEAD"],
          "Проверка коммита слияния",
          { quiet: true },
        )
        if (!proof.ok) {
          await revertMerge(id, `recorded merge commit ${recordedSha.slice(0, 12)} is not in HEAD`)
          continue
        }
        // A row merged before artifacts existed (or by an interrupted finish)
        // still needs the proof completion-audit will look for. Backfill it from the
        // recorded commit that is now proven to be in the trunk.
        const existing = verifyMergeArtifact(root, id, { mode: "history", mergedSha: recordedSha })
        if (!existing.ok) {
          const wrote = await writeReconciledProof(id, branch, recordedSha)
          if (wrote.ok) proven.push(id)
          else warnings.push(`could not record the merge-audit artifact for "${id}": ${wrote.error}`)
        }
        continue
      }
      if (ownCount === undefined) continue
      if (ownCount === 0) {
        await revertMerge(id, `task branch ${branch} has no commits of its own; the merge cannot be proven`)
        continue
      }
      const ancestor = await git(ctx, root, ["merge-base", "--is-ancestor", branch, "HEAD"], "merge-base", { quiet: true })
      if (!ancestor.ok) {
        warnings.push(`cannot prove the merge for "${id}": branch ${branch} is not an ancestor of HEAD`)
        continue
      }
      // The branch is here, carries commits and is in HEAD: its tip is the
      // merged commit. Backfill it for items merged before the SHA existed.
      const wrote = await writeReconciledProof(id, branch, branchSha)
      if (!wrote.ok) {
        warnings.push(`could not record the merge-audit artifact for "${id}": ${wrote.error}`)
        continue
      }
      const recorded = await markFeatureMerged(root, id, undefined, branchSha)
      if (recorded.changed) proven.push(id)
      if (!recorded.ok) warnings.push(`could not record the merge commit for "${id}": ${recorded.error ?? "unknown error"}`)
      continue
    }

    const ancestor = await git(ctx, root, ["merge-base", "--is-ancestor", branch, "HEAD"], "merge-base", { quiet: true })
    if (!ancestor.ok) continue
    if (ownCount === 0) continue
    if (ownCount === undefined) {
      warnings.push(`branch ${branch} is in the trunk but its base is not recorded; not repairing "${id}" (cannot prove it carried work)`)
      continue
    }
    unrecorded.push(id)
    if (input.repair === false) continue
    if (!feature) {
      warnings.push(`branch ${branch} is merged but "${id}" is not in docs/roadmap.json; cannot record it`)
      continue
    }
    const wrote = await writeReconciledProof(id, branch, branchSha)
    if (!wrote.ok) {
      warnings.push(`could not record the merge-audit artifact for "${id}": ${wrote.error}`)
      continue
    }
    const marked = markFeatureMerged(root, id, undefined, branchSha)
    if (!marked.ok) {
      warnings.push(`could not move "${id}" to merged: ${marked.error ?? "unknown error"}`)
      continue
    }
    repaired.push(id)
  }

  if (repaired.length > 0 || reverted.length > 0 || proven.length > 0) {
    const docs = await commitTrunkDocs(ctx, undefined, input.roadmap)
    if (!docs.ok) {
      warnings.push(`could not commit reconciled roadmap status: ${docs.error}`)
    } else {
      warnings.push(...docs.warnings)
    }
  }

  return { ok: true, unrecorded, repaired, reverted, proven, warnings }
}

export async function status(
  input: { root: string } & WorktreeRunOptions,
): Promise<
  | {
      ok: true
      items: TaskWorktreeInfo[]
      unrecorded: string[]
      repaired: string[]
      reverted: string[]
      proven: string[]
      warnings: string[]
    }
  | { ok: false; error: string }
> {
  const provisional = makeContext(input.root, input, "status", NOOP_LOG)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, error: located.error }
  const root = located.root
  const ctx = makeContext(root, input, "status", NOOP_LOG)
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  if (!listed.ok) return { ok: false, error: failure(listed, "failed to list worktrees") }
  const items: TaskWorktreeInfo[] = []
  for (const item of taskWorktrees(root, parseWorktreeList(listed.stdout))) {
    // "Where did the previous process stop" needs the worktree's own state,
    // not just its existence: uncommitted files are progress to continue, and
    // branch commits are work that still has to be reviewed and merged.
    const dirty = await git(ctx, item.directory, ["status", "--porcelain", "--untracked-files=all"], "Состояние worktree", {
      quiet: true,
    })
    const ahead = await git(ctx, root, ["rev-list", "--count", `HEAD..${item.branch}`], "Коммиты ветки", { quiet: true })
    items.push({
      ...item,
      base: await baseFor(ctx, root, item.branch),
      ...(dirty.ok ? { dirty: parseStatus(dirty.stdout).map((entry) => entry.path) } : {}),
      ...(ahead.ok ? { commits: Number(ahead.stdout.trim()) } : {}),
    })
  }
  // `status` is the operator's health check: repair by default so a crashed
  // finish cannot stay merged-but-unrecorded. The repair is deterministic and
  // never promotes to done.
  const reconciled = await reconcile({ ...input, root, repair: true })
  return {
    ok: true,
    items,
    unrecorded: reconciled.unrecorded,
    repaired: reconciled.repaired,
    reverted: reconciled.reverted,
    proven: reconciled.proven,
    warnings: reconciled.warnings,
  }
}

/** The trunk's uncommitted changes outside roadmap metadata. */
export async function trunkChanges(
  root: string,
  options: WorktreeRunOptions = {},
): Promise<{ ok: true; blocked: string[] } | { ok: false; error: string }> {
  const ctx = makeContext(root, options, "status", NOOP_LOG)
  const statusResult = await git(ctx, root, ["status", "--porcelain", "--untracked-files=all"], "Состояние trunk", { quiet: true })
  if (!statusResult.ok) return { ok: false, error: failure(statusResult, "failed to read trunk status") }
  return {
    ok: true,
    blocked: classifyTrunkChanges(parseStatus(statusResult.stdout), (file) => isCommittableTrunkPath(file, options.roadmap)).blocked.map(
      (entry) => entry.path,
    ),
  }
}

/**
 * Refuse to finish a stage that deletes or archives the human backlog. Both the
 * worktree's pending changes and the commits already on the task branch are
 * checked, so a deletion cannot slip in either before or during `finish`.
 */
export async function humanBacklogGuard(
  ctx: Ctx,
  directory: string,
  base: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const pending = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "Проверка backlog", { quiet: true })
  if (!pending.ok) return { ok: false, error: failure(pending, "failed to read worktree status") }
  const violations = humanBacklogDestroyed(parseStatus(pending.stdout))

  if (base) {
    // Three-dot, not two: `base HEAD` would also show files the TRUNK added
    // after the branch was created, and a new human backlog file landing in
    // the trunk mid-stage would look like the stage deleted it.
    const diff = await git(ctx, directory, ["diff", "--name-status", `${base}...HEAD`], "Проверка backlog", { quiet: true })
    if (diff.ok) violations.push(...humanBacklogDestroyed(parseNameStatus(diff.stdout)))
  }

  if (violations.length === 0) return { ok: true }
  return {
    ok: false,
    error: [
      "refusing to finish: this stage deletes or archives human-owned backlog files.",
      ...violations.map((entry) => `  ${entry.code} ${entry.from ? `${entry.from} -> ${entry.path}` : entry.path}`),
      "",
      "`docs/backlog/` is input. `docs/roadmap.json` is the plan",
      "that comes AFTER them — never their source. Restore the files and finish again.",
      "Nothing was committed.",
    ].join("\n"),
  }
}

/** Idempotent alias used by the harness before it resumes a roadmap stage. */
export async function ensure(input: { root: string; id: string; base?: string } & WorktreeRunOptions): Promise<StartResult> {
  return start(input)
}
