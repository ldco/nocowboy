/**
 * External validator probes for the devops domain.
 *
 * A deterministic config read is always available; a native validator is not.
 * This module probes for `nginx`, `hadolint`, `kubeconform` and `actionlint`
 * and runs the real command only when the binary exists. The outcome records
 * the captured exit code and output verbatim. When the binary is absent the
 * outcome is `{ ran: false, reason: "not-installed" }` — the report then says
 * the config check was used. Validator output is never fabricated.
 */

import type { DetectedInfraTool } from "./types"

type ValidatorReason = "not-installed" | "no-target" | "timeout" | "spawn-failed"

export interface ValidatorOutcome {
  /** Tool family the validator belongs to. */
  tool: string
  /** Human-readable command, e.g. `nginx -t -c nginx.conf`. */
  command: string
  ran: boolean
  /** Why the validator did not run. Present only when `ran` is false. */
  reason?: ValidatorReason
  /** Real exit code, only when the command actually ran. */
  exitCode?: number
  /** Real captured stdout/stderr, only when the command actually ran. */
  output?: string
}

interface ValidatorDeps {
  /** Resolve a binary to an absolute path; `undefined` when it is not installed. */
  which?: (binary: string) => string | undefined
  /** Run a binary and capture its output. Returns `undefined` when spawn fails. */
  run?: (binary: string, args: readonly string[], cwd: string) => { exitCode: number; output: string } | undefined
}

interface ValidatorSpec {
  tool: string
  binary: string
  /** Arguments for the first matching file set; `undefined` when not applicable. */
  args: (paths: readonly string[]) => string[] | undefined
}

const SPECS: readonly ValidatorSpec[] = [
  { tool: "nginx", binary: "nginx", args: (paths) => (paths[0] ? ["-t", "-c", paths[0]] : undefined) },
  { tool: "docker", binary: "hadolint", args: (paths) => (paths[0] ? [paths[0]] : undefined) },
  { tool: "kubernetes", binary: "kubeconform", args: (paths) => (paths.length > 0 ? ["-strict", "-summary", ...paths] : undefined) },
  { tool: "ci", binary: "actionlint", args: (paths) => (paths.length > 0 ? [...paths] : undefined) },
]

/** A tool's validator uses the first file that proves the tool. */
function toolFiles(tool: DetectedInfraTool): string[] {
  return [...tool.files]
}

/** Probe the native validator for every detected adapter-backed tool family. */
export function probeValidators(
  root: string,
  detected: readonly DetectedInfraTool[],
  deps: ValidatorDeps = {},
): ValidatorOutcome[] {
  const which =
    deps.which ??
    ((binary: string) => (typeof Bun !== "undefined" && typeof Bun.which === "function" ? Bun.which(binary) ?? undefined : undefined))
  const run =
    deps.run ??
    ((binary: string, args: readonly string[], cwd: string) => {
      let result
      try {
        result = Bun.spawnSync({ killSignal: "SIGKILL", cmd: [binary, ...args], cwd, timeout: 30_000, stdout: "pipe", stderr: "pipe", windowsHide: true })
      } catch {
        // A binary that disappeared after the `which` probe cannot be validated.
        return undefined
      }
      if (result.exitCode === null) return undefined
      const stdout = result.stdout?.toString() ?? ""
      const stderr = result.stderr?.toString() ?? ""
      return { exitCode: result.exitCode, output: `${stdout}${stderr}`.trim() }
    })
  const outcomes: ValidatorOutcome[] = []
  const seen = new Set<string>()
  for (const spec of SPECS) {
    const tools = detected.filter((tool) => tool.adapter === spec.tool)
    if (tools.length === 0) continue
    const paths = tools.flatMap(toolFiles)
    const args = spec.args(paths)
    if (!args) {
      outcomes.push({ tool: spec.tool, command: spec.binary, ran: false, reason: "no-target" })
      continue
    }
    const command = `${spec.binary} ${args.join(" ")}`
    if (seen.has(spec.tool)) continue
    seen.add(spec.tool)
    if (!which(spec.binary)) {
      outcomes.push({ tool: spec.tool, command, ran: false, reason: "not-installed" })
      continue
    }
    const result = run(spec.binary, args, root)
    if (!result) {
      outcomes.push({ tool: spec.tool, command, ran: false, reason: "spawn-failed" })
      continue
    }
    outcomes.push({ tool: spec.tool, command, ran: true, exitCode: result.exitCode, output: result.output })
  }
  return outcomes
}

/** One report line per validator: real output or an honest reason. */
export function renderValidatorLine(outcome: ValidatorOutcome): string {
  if (!outcome.ran) return `${outcome.tool}: ${outcome.reason ?? "not run"} — deterministic config check applied (validator ${outcome.command.split(" ")[0] ?? outcome.tool})`
  const verdict = outcome.exitCode === 0 ? "exit 0" : `exit ${outcome.exitCode ?? "?"}`
  const output = (outcome.output ?? "").trim().replace(/\s+/g, " ")
  return `${outcome.tool}: ${outcome.command} (${verdict})${output ? ` — ${output.slice(0, 240)}` : " — no output"}`
}
