// Starting a stage: the sandbox decision and the branch resolution that both
// run before any git mutation.

import { readRoadmapMerged } from "../archive"
import { hasRunnableVerify } from "../verify"
import { writeSandboxRecord, type SandboxRecord } from "@/nocowboy/sandbox/store"
import { baseFor, currentBranch } from "../task-worktree-branch"
import { failure, git, interrupted, type Ctx } from "../task-worktree-git"
import type { WorktreeRunOptions } from "../worktree-runner"
import type { StartInput } from "./api-types"
import { resolveSandbox } from "./sandbox"

export type SandboxDecision = { ok: true; record: SandboxRecord; warnings: string[] } | { ok: false; error: string }

/** Resolve and record the sandbox profile; a high-risk item must be provably sandboxed. */
export function prepareSandbox(root: string, id: string, input: StartInput & WorktreeRunOptions): SandboxDecision {
  const sandbox = resolveSandbox({
    root,
    id,
    ...(input.sandbox ? { sandbox: input.sandbox } : {}),
    ...(input.dockerAvailable !== undefined ? { dockerAvailable: input.dockerAvailable } : {}),
    ...(input.env ? { env: input.env } : {}),
    appliedBy: "start",
  })
  if (!sandbox.ok) return { ok: false, error: sandbox.error }
  const warnings = [...sandbox.warnings]
  const feature = readRoadmapMerged(root).data?.features?.find((entry) => entry.id === id)
  // An item without a runnable verify directive cannot merge: `finish` refuses
  // it and the run's admission never claims it (ADR-025). Say so at a manual
  // start so an override knows the merge will refuse until the proof exists.
  if (feature && !hasRunnableVerify(feature)) {
    warnings.push(
      `"${id}" has no runnable verify directive: the merge gate will refuse it. ` +
        `Author the proof in the backlog ticket and run \`nocowboy roadmap backfill-verify\`, or add a runnable "verify" to docs/roadmap.json.`,
    )
  }
  const recorded = writeSandboxRecord(root, sandbox.record)
  if (recorded.ok) return { ok: true, record: sandbox.record, warnings }
  if (sandbox.record.risk === "high") {
    return {
      ok: false,
      error: [
        `the sandbox profile for the high-risk item "${id}" could not be recorded: ${recorded.error}`,
        "Refusing to start: a high-risk item must be provably sandboxed before a worker runs.",
      ].join("\n"),
    }
  }
  warnings.push(`sandbox profile not recorded: ${recorded.error}`)
  return { ok: true, record: sandbox.record, warnings }
}

export type BaseDecision =
  | { ok: true; base: string; baseSha?: string }
  | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }

/** The branch the new worktree starts from, and the commit it resolves to. */
export async function resolveBase(ctx: Ctx, root: string, input: StartInput): Promise<BaseDecision> {
  const base = (input.base ?? "").trim() || (await currentBranch(ctx, root))
  if (!base) {
    return {
      ok: false,
      error: "the main workspace is on a detached HEAD; check out a branch before starting a task worktree",
    }
  }
  const verified = await git(ctx, root, ["rev-parse", "--verify", `${base}^{commit}`], "Проверка базовой ветки", { quiet: true })
  if (!verified.ok) {
    if (interrupted(verified)) {
      return {
        ok: false,
        error: failure(verified, "base check interrupted"),
        cancelled: verified.cancelled,
        timedOut: verified.timedOut,
      }
    }
    return { ok: false, error: `base does not resolve to a commit: ${base}` }
  }
  return { ok: true, base, baseSha: verified.stdout.trim() }
}

