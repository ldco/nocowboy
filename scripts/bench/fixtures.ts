import fs from "node:fs/promises"
import path from "node:path"
import type { CheckReport } from "./types"

export const FIXTURES_ROOT = path.join(import.meta.dir, "fixtures")

export interface CheckRun {
  report?: CheckReport
  output: string
  exitCode: number
}

/** Copy `fixtures/<name>/repo` into the task working directory. */
export async function materialize(
  fixture: string,
  target: string,
  fixturesRoot: string = FIXTURES_ROOT,
): Promise<void> {
  const source = path.join(fixturesRoot, fixture, "repo")
  if (!(await exists(source))) throw new Error(`fixture ${fixture} has no repo/ directory`)
  await fs.mkdir(target, { recursive: true })
  await fs.cp(source, target, { recursive: true })
}

/**
 * Overlay `solution/` (the reference patch used by the mocked agent) or
 * `broken/` (the negative control) on top of the materialized repo.
 * A missing solution is a fixture bug; a missing broken patch is a no-op so a
 * control can be expressed as "the agent changed nothing".
 */
export async function applyOverlay(
  fixture: string,
  overlay: "solution" | "broken",
  target: string,
  fixturesRoot: string = FIXTURES_ROOT,
): Promise<void> {
  const source = path.join(fixturesRoot, fixture, overlay)
  if (!(await exists(source))) {
    if (overlay === "solution") throw new Error(`fixture ${fixture} has no solution/ directory`)
    return
  }
  await fs.cp(source, target, { recursive: true })
}

/** Run the fixture's hidden grader against the produced working copy. */
export async function runCheck(input: {
  fixture: string
  cwd: string
  fixturesRoot?: string
  timeoutMs?: number
}): Promise<CheckRun> {
  const fixturesRoot = input.fixturesRoot ?? FIXTURES_ROOT
  const script = path.join(fixturesRoot, input.fixture, "check.mjs")
  if (!(await exists(script))) throw new Error(`fixture ${input.fixture} has no check.mjs`)

  const timeoutMs = input.timeoutMs ?? 60_000
  const proc = Bun.spawn(["bun", script], {
    cwd: input.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1" },
  })
  const timer = setTimeout(() => proc.kill(9), timeoutMs)
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    const output = `${stdout}${stderr}`
    return { report: parseCheckReport(output), output, exitCode }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The grader protocol is one machine-readable line at the end of its output:
 *
 *   BENCH_CHECK {"checks":[{"name":"...","ok":true}],"defectsExpected":3}
 *
 * Anything else is a fixture failure, not a pass.
 */
export function parseCheckReport(output: string): CheckReport | undefined {
  const prefix = "BENCH_CHECK "
  const line = output
    .split("\n")
    .map((text) => text.trim())
    .filter((text) => text.startsWith(prefix))
    .at(-1)
  if (!line) return undefined

  let parsed: unknown
  try {
    parsed = JSON.parse(line.slice(prefix.length))
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== "object") return undefined
  const candidate = parsed as Record<string, unknown>
  if (!Array.isArray(candidate.checks)) return undefined

  const checks = candidate.checks.map((entry) => {
    if (entry === null || typeof entry !== "object") return undefined
    const check = entry as Record<string, unknown>
    if (typeof check.name !== "string" || typeof check.ok !== "boolean") return undefined
    const result: CheckReport["checks"][number] = { name: check.name, ok: check.ok }
    if (typeof check.error === "string") result.error = check.error
    return result
  })
  if (checks.some((check) => check === undefined)) return undefined

  const report: CheckReport = { checks: checks as CheckReport["checks"] }
  for (const field of ["defectsExpected", "defectsFound", "falsePositives", "probesTotal", "probesPassed"] as const) {
    const value = candidate[field]
    if (value === undefined) continue
    if (!Number.isInteger(value) || (value as number) < 0) return undefined
    report[field] = value as number
  }
  return report
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}
