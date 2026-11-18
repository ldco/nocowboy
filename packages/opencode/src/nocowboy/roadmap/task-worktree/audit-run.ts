// The two audits a merge runs: the cheap level-A regression check over the
// files it changed, and the required audit-diff gate against the trunk baseline.

import { existsSync } from "node:fs"
import path from "node:path"
import { AUDIT_BASELINES } from "@/nocowboy/audit/baseline"
import { runCommand } from "../worktree-runner"
import { failure, git, type Ctx } from "../task-worktree-git"

/**
 * Level-A targeted audit: after a merge, run the roadmap verifier scoped to the
 * files that merge changed. It is a cheap early signal, not the final gate —
 * the whole-roadmap audit (level B) still runs after the batch. A failure here
 * means a done feature regressed, so the merge must not be marked done.
 */
export async function runLevelAAudit(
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
type GateModule = {
  mergeGateScriptArgs: (input: { root: string; changed: string[]; baselinePath: string }) => string[]
}

/** One argv rendering the user can paste to re-run the gate. */
function renderArgv(argv: string[]): string {
  return [argv[0], argv[1], ...argv.slice(2).map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))].join(" ")
}

/** The repository ships `audit-ci.ts`: stream it through the worktree runner. */
async function runScriptAudit(
  ctx: Ctx,
  input: { trunkRoot: string; tree: string; files: string[] },
  script: string,
  baselinePath: string,
  gate: GateModule,
): Promise<{
  ran: boolean
  ok: boolean
  exitCode?: number
  output: string
  command: string
  cancelled?: boolean
  timedOut?: boolean
}> {
  const argv = [
    "bun",
    script,
    ...gate.mergeGateScriptArgs({ root: input.tree, changed: input.files, baselinePath }),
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
    command: renderArgv(argv),
    ...(result.cancelled ? { cancelled: true } : {}),
    ...(result.timedOut ? { timedOut: true } : {}),
  }
}

export async function runMergeGateAudit(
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

  if (script) return runScriptAudit(ctx, input, script, analysisBaseline, { mergeGateScriptArgs })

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
