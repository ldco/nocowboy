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
import { readRoadmapMerged } from "@/nocowboy/roadmap/archive"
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
}

/** Resolve the whole-roadmap verifier for this checkout. */
export function resolveAuditCommand(root: string, explicit?: string): string | undefined {
  const given = explicit?.trim()
  if (given) return given
  if (existsSync(path.join(root, "scripts", "verify-roadmap.ts"))) return "bun run scripts/verify-roadmap.ts"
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

async function runVerifier(input: {
  root: string
  command: string
  timeoutMs: number
}): Promise<{ ok: boolean; code: number; timedOut: boolean; output: string; durationMs: number }> {
  const started = Date.now()
  const shell = process.platform === "win32" ? ["cmd", "/c", input.command] : ["bash", "-lc", input.command]
  const proc = Bun.spawn(shell, { cwd: input.root, stdout: "pipe", stderr: "pipe" })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill()
  }, input.timeoutMs)
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const code = await proc.exited
  clearTimeout(timer)
  return {
    ok: code === 0 && !timedOut,
    code,
    timedOut,
    output: `${stdout}\n${stderr}`.trim(),
    durationMs: Date.now() - started,
  }
}

/** Run the whole-roadmap verifier in the trunk. Never throws. */
export async function run(input: {
  root: string
  command?: string
  timeoutMs?: number
}): Promise<AuditRun> {
  const empty: AuditRun = { ok: false, head: "", done: 0, total: 0, inProgress: [], output: "", durationMs: 0 }
  const roadmap = readRoadmapFile(input.root)
  if (roadmap.error) return { ...empty, error: `no readable docs/roadmap.json in ${input.root}: ${roadmap.error}` }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) return { ...empty, error: `docs/roadmap.json in ${input.root} has no features to audit` }

  const command = resolveAuditCommand(input.root, input.command)
  if (!command) {
    return {
      ...empty,
      error: "no roadmap verifier found; pass command=... (for example `bun run scripts/verify-roadmap.ts`)",
      done: summary.done,
      total: summary.total,
      inProgress: summary.inProgress,
    }
  }

  const timeoutMs = input.timeoutMs ?? timeoutFromEnv()
  const result = await runVerifier({ root: input.root, command, timeoutMs })
  recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: result.durationMs })
  return {
    ok: result.ok,
    command,
    head: head(input.root),
    done: summary.done,
    total: summary.total,
    inProgress: summary.inProgress,
    exitCode: result.code,
    timedOut: result.timedOut,
    output: result.output,
    durationMs: result.durationMs,
  }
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
  done: number
  inProgress: string[]
}): Promise<{ pending: boolean; ran: boolean; text: string }> {
  if (!input.goal?.roadmap) return { pending: false, ran: false, text: "" }
  if (!auditPending(input.goal, input.done)) return { pending: false, ran: false, text: "" }
  if (input.inProgress.length > 0) {
    return {
      pending: true,
      ran: false,
      text: Autopilot.auditInstruction({ pending: true, inProgress: input.inProgress }),
    }
  }

  const headNow = head(input.root)
  if (
    !auditAttemptNeeded({
      pending: true,
      inProgress: [],
      head: headNow,
      done: input.done,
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
