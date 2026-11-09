import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { FIXTURES_ROOT, applyOverlay, materialize, runCheck, type CheckRun } from "./fixtures"
import { BENCH_TASKS, taskById } from "./tasks"
import type { BenchTask, CheckReport, RunResult, TaskResult } from "./types"

export const DRY_RUN_LABEL = "runner validation (mocked agent)"
export const NEGATIVE_CONTROL_LABEL = "runner negative control (mocked agent, must fail)"

/**
 * A mocked run: copy the fixture repo, apply a patch from the fixture itself
 * (the reference solution, or the deliberately wrong `broken/` patch), then run
 * the hidden grader. It measures the pipeline and nothing about a model.
 */
export interface MockedRunOptions {
  label: string
  control?: boolean
  tasks?: readonly BenchTask[]
  overlay?: "solution" | "broken"
  harness?: string
  harnessVersion?: string
  fixturesRoot?: string
  /** Kept when the caller wants to inspect the produced work trees. */
  workRoot?: string
  checkTimeoutMs?: number
  now?: () => Date
}

export async function runMocked(options: MockedRunOptions): Promise<RunResult> {
  const now = options.now ?? (() => new Date())
  const tasks = options.tasks ?? BENCH_TASKS
  const fixturesRoot = options.fixturesRoot ?? FIXTURES_ROOT
  const overlay = options.overlay ?? "solution"
  const ownRoot = options.workRoot === undefined
  const root = options.workRoot ?? (await fs.mkdtemp(path.join(os.tmpdir(), "nocowboy-bench-")))

  const startedAt = now().toISOString()
  const results: TaskResult[] = []

  try {
    for (const task of tasks) {
      const dir = path.join(root, task.id)
      const started = performance.now()
      try {
        await fs.rm(dir, { recursive: true, force: true })
        await materialize(task.fixture, dir, fixturesRoot)
        await applyOverlay(task.fixture, overlay, dir, fixturesRoot)
        const check = await runCheck({
          fixture: task.fixture,
          cwd: dir,
          fixturesRoot,
          timeoutMs: options.checkTimeoutMs,
        })
        results.push(toTaskResult(task, check, elapsedMs(started)))
      } catch (error) {
        results.push(failedTask(task, errorMessage(error), elapsedMs(started)))
      }
    }
  } finally {
    if (ownRoot) await fs.rm(root, { recursive: true, force: true })
  }

  return {
    schemaVersion: 1,
    harness: options.harness ?? "nocowboy",
    harnessVersion: options.harnessVersion ?? "workspace build",
    label: options.label,
    control: options.control ?? false,
    provenance: "dry-run-mocked",
    model: tasks[0]?.model ?? { id: "none", snapshot: "none" },
    sampling: tasks[0]?.sampling ?? { temperature: 0, maxOutputTokens: 1, maxTurns: 1, timeoutMs: 1 },
    startedAt,
    finishedAt: now().toISOString(),
    environment: { platform: process.platform, arch: process.arch, bun: Bun.version },
    tasks: results,
    notes:
      overlay === "broken"
        ? "negative control: an intentionally wrong patch was applied; failure is the expected result"
        : "mocked agent: each fixture's reference patch was applied and no model was called",
  }
}

function toTaskResult(task: BenchTask, check: CheckRun, wallTimeMs: number): TaskResult {
  const report = check.report
  const checks = report?.checks ?? []
  const checksPassed = checks.filter((entry) => entry.ok).length
  const allPassed = checks.length > 0 && checksPassed === checks.length && check.exitCode === 0

  return {
    taskId: task.id,
    kind: task.kind,
    status: allPassed ? "pass" : "fail",
    checksPassed,
    checksTotal: checks.length,
    humanInterventions: 0,
    tokensInput: 0,
    tokensOutput: 0,
    costUsd: 0,
    wallTimeMs,
    contextProbesPassed: report?.probesPassed ?? 0,
    contextProbesTotal: report?.probesTotal ?? 0,
    defectsExpected: report?.defectsExpected ?? 0,
    defectsFound: report?.defectsFound ?? 0,
    auditFalsePositives: report?.falsePositives ?? 0,
    failure: allPassed ? undefined : describeFailure(check, report),
    notes: "mocked agent: no model call, tokens and cost are zero by construction",
  }
}

function failedTask(task: BenchTask, failure: string, wallTimeMs: number): TaskResult {
  return {
    taskId: task.id,
    kind: task.kind,
    status: "fail",
    checksPassed: 0,
    checksTotal: 0,
    humanInterventions: 0,
    tokensInput: 0,
    tokensOutput: 0,
    costUsd: 0,
    wallTimeMs,
    contextProbesPassed: 0,
    contextProbesTotal: 0,
    defectsExpected: 0,
    defectsFound: 0,
    auditFalsePositives: 0,
    failure,
    notes: "fixture could not be prepared or graded",
  }
}

function describeFailure(check: CheckRun, report: CheckReport | undefined): string {
  if (!report) {
    const tail = check.output.trim().split("\n").slice(-3).join(" | ")
    return `grader produced no BENCH_CHECK line (exit ${check.exitCode})${tail ? `: ${truncate(tail, 400)}` : ""}`
  }
  const failed = report.checks.filter((entry) => !entry.ok)
  if (failed.length > 0) {
    return failed.map((entry) => `${entry.name}${entry.error ? `: ${entry.error}` : ""}`).join("; ")
  }
  return `grader exited with code ${check.exitCode} although every check reported ok`
}

function elapsedMs(started: number): number {
  return Math.max(0, Math.round(performance.now() - started))
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The bugfix task drives the negative control: one task keeps it cheap. */
export function negativeControlTasks(): readonly BenchTask[] {
  const task = taskById("bugfix-inclusive-range")
  if (!task) throw new Error("negative control task bugfix-inclusive-range is missing from the task set")
  return [task]
}
