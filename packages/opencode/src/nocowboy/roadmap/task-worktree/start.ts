// Create (or re-attach) the worktree for an item. Idempotent: a second call
// after a crash returns the existing branch instead of failing the stage.

import { existsSync, mkdirSync } from "node:fs"
import path from "node:path"
import { auditFailedFor, readFeatureStatus, readRoadmapMerged, requeueFeature } from "../archive"
import { MERGED_STATUS } from "../status"
import { hasRunnableVerify } from "../verify"
import { writeSandboxRecord, type SandboxRecord } from "@/nocowboy/sandbox/store"
import { ensureLinkedTask, type LinkedTaskSummary, type TaskLinkSender } from "../task-link"
import { BASE_CONFIG_KEY, parseWorktreeList, taskWorktrees, worktreePath } from "../task-worktree-paths"
import { baseFor, branchExists, currentBranch, ensureExcluded, locateRoot } from "../task-worktree-branch"
import {
  NOOP_LOG,
  failure,
  git,
  interrupted,
  makeContext,
  type Ctx,
} from "../task-worktree-git"
import { normalizeID, taskBranch } from "../id"
import { clearApproval, clearWorkerSession } from "../worker-session"
import type { WorktreeRunOptions } from "../worktree-runner"
import type { StartInput, StartResult, WorktreeStep } from "./api-types"
import { planCreate } from "./plan"
import { prepareSandbox, resolveBase } from "./start-prep"
import { refuseNonExecutable } from "./executable-guard"

/**
 * Open (or reuse) the single NUTAUSIK task for this roadmap item. Failure is a
 * warning: a memory outage must not strand valid code work, and the drift
 * detector reports the missing link afterwards.
 */
export async function linkTask(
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

/** The commands that create the worktree, reusing an orphaned branch when one exists. */
async function startSteps(
  ctx: Ctx,
  root: string,
  id: string,
  base: string,
  baseSha: string | undefined,
  branch: string,
  directory: string,
): Promise<WorktreeStep[]> {
  // Reuse an orphaned branch (previous crash after `worktree add` failed): the
  // branch holds the work and a fresh branch would strand it.
  if (await branchExists(ctx, root, branch)) {
    return [
      { cwd: "root", args: ["worktree", "add", directory, branch], description: "Присоединение worktree к существующей ветке" },
      { cwd: "root", args: ["config", `branch.${branch}.${BASE_CONFIG_KEY}`, base], description: "Запись базовой ветки" },
    ]
  }
  return planCreate({ root, id, base, ...(baseSha ? { baseSha } : {}) }).steps.map((step) => ({
    ...step,
    description: step.args[0] === "worktree" ? "Создание worktree" : "Запись базовой ветки",
  }))
}

async function runSteps(
  ctx: Ctx,
  root: string,
  directory: string,
  steps: WorktreeStep[],
): Promise<{ ok: true } | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }> {
  for (const step of steps) {
    const cwd = step.cwd === "root" ? root : directory
    const result = await git(ctx, cwd, step.args, step.description)
    if (!result.ok) {
      return {
        ok: false,
        error: `${step.description}: ${failure(result, "git failed")}`,
        cancelled: result.cancelled,
        timedOut: result.timedOut,
      }
    }
  }
  return { ok: true }
}

type ExistingWorktree =
  | { kind: "error"; error: string }
  | { kind: "none" }
  | { kind: "reused"; result: Omit<Extract<StartResult, { ok: true }>, "logPath"> }

function mergeWarnings(warnings: string[], linked: { task?: LinkedTaskSummary; warnings?: string[] }) {
  const all = [...warnings, ...(linked.warnings ?? [])]
  return { ...(linked.task ? { task: linked.task } : {}), ...(all.length ? { warnings: all } : {}) }
}

/** An already-registered worktree: re-attach instead of failing the stage. */
async function reuseExisting(
  ctx: Ctx,
  root: string,
  id: string,
  branch: string,
  taskLink: StartInput["taskLink"],
  sandbox: SandboxRecord,
  warnings: string[],
): Promise<ExistingWorktree> {
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  if (!listed.ok) return { kind: "error", error: failure(listed, "failed to list worktrees") }
  const existing = taskWorktrees(root, parseWorktreeList(listed.stdout)).find((item) => item.id === id)
  if (!existing) return { kind: "none" }
  const linked = await linkTask(root, id, taskLink)
  return {
    kind: "reused",
    result: {
      ok: true,
      info: { ...existing, base: await baseFor(ctx, root, branch) },
      created: false,
      sandbox,
      ...mergeWarnings(warnings, linked),
    },
  }
}

export async function startInternal(input: StartInput & WorktreeRunOptions): Promise<StartResult> {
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

  const sandbox = prepareSandbox(root, id, input)
  if (!sandbox.ok) return { ok: false, error: `sandbox policy refused "${id}": ${sandbox.error}`, logPath: ctx.log.path }
  const warnings = sandbox.warnings

  const branch = taskBranch(id)
  const directory = worktreePath(root, id)
  const existing = await reuseExisting(ctx, root, id, branch, input.taskLink, sandbox.record, warnings)
  if (existing.kind === "error") return { ok: false, error: existing.error, logPath: ctx.log.path }
  if (existing.kind === "reused") return { ...existing.result, logPath: ctx.log.path }

  const base = await resolveBase(ctx, root, input)
  if (!base.ok) return { ...base, logPath: ctx.log.path }
  if (existsSync(directory)) {
    return {
      ok: false,
      error: `worktree directory already exists but is not registered: ${directory}. Run worktree(action="abort", id="${id}") to clean it up.`,
      logPath: ctx.log.path,
    }
  }

  await ensureExcluded(ctx, root)
  mkdirSync(path.dirname(directory), { recursive: true })
  const steps = await startSteps(ctx, root, id, base.base, base.baseSha, branch, directory)
  const ran = await runSteps(ctx, root, directory, steps)
  if (!ran.ok) return { ...ran, logPath: ctx.log.path }

  clearWorkerSession(root, id)
  clearApproval(root, id)
  const linked = await linkTask(root, id, input.taskLink)
  return {
    ok: true,
    info: { id, directory, branch, base: base.base },
    created: true,
    logPath: ctx.log.path,
    sandbox: sandbox.record,
    ...mergeWarnings(warnings, linked),
  }
}

/** Create (or re-attach) the worktree for an item, with its claim metrics. */
export async function start(input: StartInput & WorktreeRunOptions): Promise<StartResult> {
  // Строка с executable:false — реестр/эпик/решение: worktree под неё не заводим.
  const notWork = refuseNonExecutable(input.root, normalizeID(input.id) ?? "")
  if (notWork) return { ok: false, error: notWork }
  const result = await startInternal(input)
  if (result.ok) {
    input.metrics?.record({ item: result.info.id, phase: "claimed", state: "done" })
    input.metrics?.record({ item: result.info.id, phase: "worker", state: "running" })
  }
  return result
}
