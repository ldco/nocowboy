// Audit #2 — the whole-roadmap functional audit.
//
// Audit #1 (merge integrity) is cheap and lives inside worktree finish. This
// one is expensive and must see the merged trunk after the stage was marked
// done: it runs the project's full roadmap verifier, which executes the verify
// directives of every done feature. The harness calls it automatically when an
// audit is due and no stage is in progress; the roadmap_audit tool exposes the
// same runner for manual re-runs and status.

import { existsSync } from "node:fs"
import path from "node:path"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { normalizeUnreviewedDone, readRoadmapMerged, reopenFeatures, settleReviews, type ReviewAudit } from "@/nocowboy/roadmap/archive"
import { REVIEW_STATUS } from "@/nocowboy/roadmap/status"
import { GoalService, auditAttemptNeeded, auditPending, type Goal } from "@/nocowboy/session/goal"
import { emptyTokens } from "@/nocowboy/phase-cost"
import { recordPhase } from "@/nocowboy/phase-cost-store"

export interface AuditRun {
  /** The verifier exited 0. */
  ok: boolean
  /** Why the audit could not be started (no roadmap, no command). */
  error?: string
  command?: string
  head: string
  done: number
  total: number
  inProgress: string[]
  exitCode?: number
  timedOut?: boolean
  output: string
  durationMs: number
  /** In-review items the passing audit promoted to done. */
  promoted: string[]
  /** In-review items the failing audit returned to in_progress. */
  returned: string[]
  /** Done features the failing audit re-opened for a fix (self-heal). */
  reopened?: string[]
  /** Non-fatal problems while persisting the review result. */
  warnings: string[]
}

/**
 * Feature ids the project verifier reported as failing (`FAIL <id>` lines).
 * The verifier contract exists so the audit can turn a failure into work
 * instead of blindly re-bouncing every in-review item.
 */
export function parseFailedIds(output: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*FAIL\s+(\S+)/)
    if (!match?.[1] || seen.has(match[1])) continue
    seen.add(match[1])
    ids.push(match[1])
  }
  return ids
}

/** Resolve the whole-roadmap verifier for this checkout. */
export function resolveAuditCommand(root: string, explicit?: string): string | undefined {
  const given = explicit?.trim()
  if (given) return given
  // Audit #2 is the full check: the active plan AND the finished archive.
  // The default (active-only) scope is for ordinary commits.
  if (existsSync(path.join(root, "scripts", "verify-roadmap.ts"))) return "bun run scripts/verify-roadmap.ts --all"
  for (const name of ["opencode", "nocowboy"]) {
    if (existsSync(path.join(root, "packages", name, "src", "index.ts"))) {
      return `bun run --cwd packages/${name} src/index.ts roadmap verify`
    }
  }
  return undefined
}

export function readRoadmapFile(root: string): { json: unknown; error?: string } {
  // Active + finished: the audit checks every done feature, archived or not.
  const merged = readRoadmapMerged(root)
  if (merged.error) return { json: undefined, error: merged.error }
  return { json: merged.data }
}

export function summarize(root: string):
  | { ok: true; summary: Autopilot.RoadmapSummary }
  | { ok: false; error: string } {
  const roadmap = readRoadmapFile(root)
  if (roadmap.error) return { ok: false, error: `no readable docs/roadmap.json in ${root}: ${roadmap.error}` }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) return { ok: false, error: `docs/roadmap.json in ${root} has no features to audit` }
  return { ok: true, summary }
}

export function tail(text: string, lines: number): string {
  const all = text.trimEnd().split("\n")
  return all.slice(-lines).join("\n")
}

export function head(root: string): string {
  const result = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, stdout: "pipe", stderr: "pipe" })
  return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : ""
}

function timeoutFromEnv(): number {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS"])
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 60 * 60 * 1000) : 30 * 60 * 1000
}

function killTree(proc: { pid: number; kill: () => void }) {
  if (process.platform !== "win32") {
    try {
      // The verifier may spawn its own children (bun -> tests -> processes).
      // Kill the group so a timed-out audit cannot leave a runaway tree.
      process.kill(-proc.pid, "SIGKILL")
      return
    } catch {
      // Fall through to the direct pid.
    }
  }
  try {
    proc.kill()
  } catch {
    // Already gone.
  }
}

/**
 * Live verifier processes.
 *
 * `detached: true` puts each verifier in its own process group so `killTree`
 * can SIGKILL the whole tree (bun -> tests -> ...) without touching the TUI.
 * The cost: a detached child is NOT killed when this process exits, so closing
 * the TUI (or quitting the app) orphaned a running audit — the 2026-11-05
 * incident where `verify-roadmap --all` kept running after the window closed.
 * Track live procs and reap them on exit and on the signals a closing terminal
 * or supervisor sends.
 */
const liveVerifiers = new Set<{ pid: number; kill: () => void }>()
let verifierReaperInstalled = false
function installVerifierReaper() {
  if (verifierReaperInstalled) return
  verifierReaperInstalled = true
  const reap = () => {
    for (const proc of liveVerifiers) {
      try {
        killTree(proc)
      } catch {
        // Already gone.
      }
    }
    liveVerifiers.clear()
  }
  // Normal exit (quit key, process.exit) and a drained event loop.
  process.on("exit", reap)
  process.on("beforeExit", reap)
  // A closed terminal sends SIGHUP; a supervisor/subagent stop sends SIGTERM.
  // Reap, then let the default disposition terminate this process.
  for (const signal of ["SIGHUP", "SIGTERM"] as const) {
    process.on(signal, () => {
      reap()
      process.removeAllListeners(signal)
      process.kill(process.pid, signal)
    })
  }
}

async function runVerifier(input: {
  root: string
  command: string
  timeoutMs: number
  signal?: AbortSignal
  /** Streams verifier output as it arrives, so a long audit is never silent. */
  onOutput?: (chunk: string) => void
}): Promise<{
  ok: boolean
  code: number
  timedOut: boolean
  cancelled: boolean
  output: string
  durationMs: number
}> {
  const started = Date.now()
  const shell = process.platform === "win32" ? ["cmd", "/c", input.command] : ["bash", "-lc", input.command]
  if (input.signal?.aborted) {
    return { ok: false, code: 1, timedOut: false, cancelled: true, output: "cancelled before start", durationMs: 0 }
  }
  installVerifierReaper()
  const proc = Bun.spawn(shell, {
    cwd: input.root,
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
  })
  liveVerifiers.add(proc)
  let timedOut = false
  let cancelled = false
  const stop = () => {
    killTree(proc)
  }
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, input.timeoutMs)
  const onAbort = () => {
    cancelled = true
    stop()
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  // Read both pipes as they fill instead of buffering until exit: the roadmap
  // verifier can run for many minutes, and a silent tool row is indistinguishable
  // from a hang (the 2026-11-04 incident).
  let stdout = ""
  let stderr = ""
  const read = async (stream: ReadableStream<Uint8Array> | undefined, name: "stdout" | "stderr") => {
    if (!stream) return
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        if (!chunk) continue
        if (name === "stdout") stdout += chunk
        else stderr += chunk
        try {
          input.onOutput?.(chunk)
        } catch {
          // A UI callback must never break the audit.
        }
      }
    } catch {
      // A killed child closes its pipes abruptly; expected on timeout/cancel.
    }
  }
  const [code] = await Promise.all([
    proc.exited,
    read(proc.stdout as ReadableStream<Uint8Array> | undefined, "stdout"),
    read(proc.stderr as ReadableStream<Uint8Array> | undefined, "stderr"),
  ]).finally(() => {
    liveVerifiers.delete(proc)
  })
  clearTimeout(timer)
  input.signal?.removeEventListener("abort", onAbort)
  return {
    ok: code === 0 && !timedOut && !cancelled,
    code,
    timedOut,
    cancelled,
    output: `${stdout}\n${stderr}`.trim(),
    durationMs: Date.now() - started,
  }
}

/**
 * Commit only the roadmap metadata an audit touched, so a passing audit leaves
 * the trunk clean instead of relying on the next stage's finish to pick it up.
 * A non-git checkout is not an error: the files were still updated on disk.
 */
function commitReviewMetadata(root: string, message: string): { ok: boolean; committed: boolean; error?: string } {
  const inside = Bun.spawnSync(["git", "rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (inside.exitCode !== 0) return { ok: true, committed: false }
  const paths = [
    "docs/roadmap.json",
    ...(existsSync(path.join(root, "docs", "roadmap-finished.json")) ? ["docs/roadmap-finished.json"] : []),
    ...(existsSync(path.join(root, "docs", "backlog")) ? ["docs/backlog"] : []),
  ]
  const add = Bun.spawnSync(["git", "add", "--", ...paths], { cwd: root, stdout: "pipe", stderr: "pipe" })
  if (add.exitCode !== 0) {
    return { ok: false, committed: false, error: new TextDecoder().decode(add.stderr).trim() || "git add failed" }
  }
  const staged = Bun.spawnSync(["git", "diff", "--cached", "--quiet"], { cwd: root, stdout: "pipe", stderr: "pipe" })
  if (staged.exitCode === 0) return { ok: true, committed: false }
  const commit = Bun.spawnSync(["git", "commit", "--no-verify", "-m", message], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (commit.exitCode !== 0) {
    return {
      ok: false,
      committed: false,
      error: new TextDecoder().decode(commit.stderr).trim() || "git commit failed",
    }
  }
  return { ok: true, committed: true }
}

/** Run the whole-roadmap verifier in the trunk. Never throws. */
export async function run(input: {
  root: string
  command?: string
  timeoutMs?: number
  /** Tool-call abort signal: a deadline or Esc must kill the verifier tree. */
  signal?: AbortSignal
  /** Streams a visible line for the tool/chat row while the audit runs. */
  onProgress?: (line: string) => void
}): Promise<AuditRun> {
  const empty: AuditRun = {
    ok: false,
    head: "",
    done: 0,
    total: 0,
    inProgress: [],
    output: "",
    durationMs: 0,
    promoted: [],
    returned: [],
    warnings: [],
  }
  // A direct edit to `done` must not skip the review state: normalize it first,
  // so this audit verifies it and is the only thing that can keep it done.
  const warnings: string[] = []
  const normalized = normalizeUnreviewedDone(input.root)
  if (!normalized.ok) warnings.push(`could not normalize unreviewed done items: ${normalized.error ?? "unknown error"}`)
  warnings.push(...normalized.warnings)

  const roadmap = readRoadmapFile(input.root)
  if (roadmap.error) return { ...empty, warnings, error: `no readable docs/roadmap.json in ${input.root}: ${roadmap.error}` }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) {
    return { ...empty, warnings, error: `docs/roadmap.json in ${input.root} has no features to audit` }
  }

  const command = resolveAuditCommand(input.root, input.command)
  if (!command) {
    return {
      ...empty,
      warnings,
      error: "no roadmap verifier found; pass command=... (for example `bun run scripts/verify-roadmap.ts`)",
      done: summary.done,
      total: summary.total,
      inProgress: summary.inProgress,
    }
  }

  const timeoutMs = input.timeoutMs ?? timeoutFromEnv()
  input.onProgress?.(`▶ ${command}\n`)
  let result = await runVerifier({
    root: input.root,
    command,
    timeoutMs,
    signal: input.signal,
    onOutput: input.onProgress,
  })
  recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: result.durationMs })

  // H5: a project verifier may only inspect `done` features (PM4's
  // scripts/verify-roadmap.ts does exactly that). A PASS from it would then
  // promote in_review work whose own verify directives never ran. Run those
  // directives here, in the merged trunk, before any promotion.
  const reviewed = (roadmap.json as any)?.features?.filter?.((feature: any) => feature?.status === REVIEW_STATUS) ?? []
  if (result.ok && reviewed.length > 0) {
    const failures: string[] = []
    let timedOut = false
    for (const feature of reviewed) {
      const commands: string[] = Array.isArray(feature?.verify)
        ? feature.verify.filter((command: unknown): command is string => typeof command === "string" && command.trim().length > 0)
        : []
      for (const command of commands) {
        input.onProgress?.(`▶ verify ${feature.id}: ${command}\n`)
        const verified = await runVerifier({
          root: input.root,
          command,
          timeoutMs,
          signal: input.signal,
          onOutput: input.onProgress,
        })
        recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: verified.durationMs })
        if (verified.ok) continue
        timedOut = timedOut || verified.timedOut
        failures.push(
          [
            `in-review feature "${feature.id}" failed its verify directive: ${command}`,
            `exit: ${verified.code}${verified.timedOut ? " (timeout)" : ""}`,
            tail(verified.output, 40),
          ].join("\n"),
        )
        break
      }
      if (failures.length > 0) break
    }
    if (failures.length > 0) {
      result = {
        ...result,
        ok: false,
        code: 1,
        timedOut,
        output: [result.output, "", ...failures].join("\n"),
      }
    }
  }

  const auditHead = head(input.root)
  const verdict: ReviewAudit = {
    ok: result.ok,
    at: new Date().toISOString(),
    ...(auditHead ? { head: auditHead } : {}),
    command,
    ...(result.ok ? {} : { error: tail(result.output, 40) }),
  }
  // The audit is the state transition: PASS promotes in_review -> done,
  // FAIL returns in_review -> in_progress with the trail. The project verifier
  // above may have skipped in_review features; their own verify directives were
  // executed above, so promotion is earned rather than assumed.
  const expected = reviewed.map((feature: any) => feature.id).filter((id: unknown): id is string => typeof id === "string")
  // Self-heal: a verifier that prints `FAIL <id>` tells us WHICH features are
  // broken. A broken DONE feature is re-opened as work — otherwise the audit
  // re-bounces every in-review item forever and the run loops. Only the
  // in-review items that are themselves listed are returned, so good merged
  // work is not thrown away when an unrelated done feature regressed.
  const failedIds = result.ok ? [] : parseFailedIds(result.output)
  const reviewedIds = new Set(expected)
  const failedInReview = failedIds.filter((id) => reviewedIds.has(id))
  const failedDone = failedIds.filter((id) => !reviewedIds.has(id))
  const reopen =
    failedDone.length > 0
      ? reopenFeatures(input.root, failedDone, tail(result.output, 20))
      : { ok: true, reopened: [] as string[], warnings: [] as string[] }
  warnings.push(...reopen.warnings)
  if (!reopen.ok) warnings.push(`could not re-open failing feature(s): ${reopen.error ?? "unknown error"}`)
  const settled = settleReviews(input.root, verdict, {
    returnOnly: result.ok ? undefined : failedIds.length > 0 ? failedInReview : undefined,
  })
  if (!settled.ok) warnings.push(`could not settle reviews: ${settled.error ?? "unknown error"}`)
  warnings.push(...settled.warnings)

  // A PASS must move every item it claims to have verified. Silence here is
  // how the 2026-11-04 audit returned PASS with `promoted: []` and nothing moved.
  let ok = result.ok && settled.ok
  if (result.ok && settled.ok) {
    const missing = expected.filter((id: string) => !settled.promoted.includes(id))
    if (missing.length > 0) {
      ok = false
      warnings.push(
        `audit promotion invariant violated: the verifier passed but these in-review item(s) were not promoted: ${missing.join(", ")}. ` +
          "This is a harness failure, not a code failure; the audit is reported as FAIL so the state cannot silently diverge.",
      )
    }
  } else if (result.ok && !settled.ok) {
    warnings.push("the verifier passed but the review state could not be written; reporting FAIL to avoid a false promotion")
  }

  if (settled.promoted.length > 0 || settled.returned.length > 0 || reopen.reopened.length > 0) {
    const message = result.ok
      ? `docs(roadmap): audit passed — promote ${settled.promoted.length} reviewed feature(s) to done`
      : `docs(roadmap): audit failed — return ${settled.returned.length} to in_progress` +
        (reopen.reopened.length > 0 ? `, re-open ${reopen.reopened.length} done feature(s) for a fix` : "")
    const committed = commitReviewMetadata(input.root, message)
    if (!committed.ok) warnings.push(`could not commit the audit result: ${committed.error ?? "unknown error"}`)
  }

  // Recompute after promotion/archiving: the reported done count must be the
  // state the audit actually accepted, not the pre-transition snapshot.
  const after = readRoadmapFile(input.root)
  const finalSummary = after.error ? summary : Autopilot.roadmapSummaryFrom(after.json)
  return {
    ok,
    command,
    head: auditHead,
    done: finalSummary.done,
    total: finalSummary.total,
    inProgress: finalSummary.inProgress,
    exitCode: result.code,
    timedOut: result.timedOut,
    output: result.output,
    durationMs: result.durationMs,
    promoted: settled.promoted,
    returned: settled.returned,
    reopened: reopen.reopened,
    warnings,
  }
}

/**
 * One canonical rendering for an audit result. The `roadmap_audit` tool and the
 * deterministic `/roadmap-audit` command must not describe the same run
 * differently, so both call this.
 */
export function formatResult(
  result: AuditRun,
  input: { root?: string; build?: string; forced?: string[] } = {},
): string {
  const lines = [
    `Roadmap-wide audit (audit #2) — ${result.ok ? "PASS" : "FAIL"}${result.timedOut ? " (timeout)" : ""}`,
    ...(result.command ? [`command: ${result.command}`] : []),
    ...(input.root ? [`root: ${input.root}`] : []),
    ...(result.head ? [`head: ${result.head.slice(0, 12)}`] : []),
    ...(result.exitCode !== undefined ? [`exit: ${result.exitCode}`] : []),
    ...(result.durationMs ? [`duration: ${(result.durationMs / 1000).toFixed(1)}s`] : []),
    `roadmap: ${result.done}/${result.total} done`,
    ...(input.build ? [`build: ${input.build}`] : []),
    ...(result.promoted.length > 0 ? [`promoted to done: ${result.promoted.join(", ")}`] : []),
    ...(result.returned.length > 0 ? [`returned to in_progress: ${result.returned.join(", ")}`] : []),
    ...(result.reopened && result.reopened.length > 0
      ? [`re-opened a failing done feature for a fix: ${result.reopened.join(", ")}`]
      : []),
    ...(result.warnings.length > 0 ? ["warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
    ...(result.output ? ["", "--- last output ---", tail(result.output, result.ok ? 20 : 80)] : []),
  ]
  if (!result.ok) {
    lines.push(
      "",
      "The audit FAILED. Failing items were returned/re-opened for a fix; the harness will work them.",
      "Do not mark anything done yourself, do not start the next item, and do not merge another branch.",
      "Fix the trunk (or the regressed feature), then run the audit again.",
    )
  }
  if (input.forced && input.forced.length > 0) {
    lines.push(
      "",
      `FORCED: ${input.forced.join(", ")} was still in_progress, so its own verify directives were not part of this audit.`,
    )
  }
  return lines.join("\n")
}

/**
 * The harness-facing gate: run audit #2 only when it is due, no stage is in
 * progress, and the last failed attempt was at a different HEAD/done state.
 * The loop calls this; keeping the decision here makes it testable end-to-end.
 */
export async function runIfDue(input: {
  root: string
  sessionID: string
  goal: Goal | undefined
}): Promise<{ pending: boolean; ran: boolean; text: string }> {
  if (!input.goal?.roadmap) return { pending: false, ran: false, text: "" }
  // The audit is due only when merged work waits in review AND the run has
  // nothing it can start (see `auditPending`). Re-read the roadmap here so the
  // gate sees the freshest trunk, not a stale caller snapshot.
  const current = readRoadmapFile(input.root)
  const summary = current.error ? undefined : Autopilot.roadmapSummaryFrom(current.json)
  if (!summary || !auditPending(input.goal, summary)) return { pending: false, ran: false, text: "" }

  const headNow = head(input.root)
  if (
    !auditAttemptNeeded({
      pending: true,
      inProgress: [],
      head: headNow,
      done: summary.done + summary.inReview.length,
      last: input.goal.audit,
    })
  ) {
    return {
      pending: true,
      ran: false,
      text: Autopilot.auditInstruction({
        pending: true,
        merged: input.goal.mergedSinceAudit,
        last: input.goal.audit,
        manual: true,
      }),
    }
  }

  const result = await run({ root: input.root })
  if (result.error) {
    // Not a failing verifier — the audit could not even start (no roadmap, no
    // verifier). Fail closed, but tell the conductor the one action that can
    // unblock it: run the tool with the project's full check command.
    return {
      pending: true,
      ran: false,
      text: [
        `AUDIT #2 could not run: ${result.error}`,
        "Pick the project's full verification command and run the audit yourself:",
        'roadmap_audit(action="run", command="<e.g. bun run test, npm test, make check>").',
        "Do not mark the stage done and do not start new work until it passes.",
      ].join("\n"),
    }
  }

  GoalService.setAudit(input.sessionID, {
    done: result.done,
    head: result.head,
    ok: result.ok,
    ...(result.command ? { command: result.command } : {}),
  })
  return {
    pending: !result.ok,
    ran: true,
    text: result.ok ? Autopilot.auditPassedText(result) : Autopilot.auditFailedText(result),
  }
}
