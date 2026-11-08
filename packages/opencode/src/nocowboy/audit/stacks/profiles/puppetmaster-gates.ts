/**
 * PuppetMaster 4 native gates.
 *
 * PM4 owns its gates: `pnpm run check`, `lint`, `validate:pm4`, `validate:ui`,
 * `validate:deps`, `test:security` and `test:budgets`. The profile does not
 * reimplement them — it plans the gates the project actually declares, runs
 * them through an injectable runner, and turns a non-zero exit into a finding
 * with the command and the real tail of its output.
 *
 * Honesty rules:
 *   - a script the manifest does not declare is `missing`/unchecked, never a
 *     pass and never a finding;
 *   - the gate did not run (spawn failure, abort, deadline) is `unchecked`, not
 *     a fabricated gate defect;
 *   - a real non-zero exit is `fail` with the command, code and real output;
 *   - execution is opt-in: the report path uses `planNotRunPuppetMasterGates`
 *     unless the caller explicitly asks for a run.
 */

import { type SourceFile } from "../../contract/domain/source"
import { type AuditFinding } from "../../finding"
import { riseFinding } from "../../rules/architecture/finding"
import { PM4_RULE_IDS } from "./puppetmaster-rules"
import { planPuppetMasterGates, scriptLine, type PuppetMasterGate, type PuppetMasterGatePlan } from "./puppetmaster-gate-plan"
import {
  defaultPuppetMasterGateRunner,
  gateEvidenceFromOutput,
  PuppetMasterGateDidNotRun,
  type PuppetMasterGateRunner,
  type PuppetMasterGateRunInput,
  type PuppetMasterGateRunOutput,
} from "./puppetmaster-gate-runner"

export type { PuppetMasterGateRunner, PuppetMasterGateRunOutput } from "./puppetmaster-gate-runner"
export { PuppetMasterGateDidNotRun } from "./puppetmaster-gate-runner"
export { PM4_GATE_SCRIPTS, planPuppetMasterGates } from "./puppetmaster-gate-plan"
export type { PuppetMasterGate, PuppetMasterGatePlan } from "./puppetmaster-gate-plan"

export interface PuppetMasterGateOutcome {
  script: string
  command: readonly string[]
  status: "pass" | "fail" | "missing" | "unchecked" | "not-run"
  exitCode?: number
  evidence: readonly string[]
}

export interface PuppetMasterGateReport {
  outcomes: PuppetMasterGateOutcome[]
  findings: AuditFinding[]
  ranChecks: string[]
  available: readonly string[]
  missing: readonly string[]
}

function outcomeFor(
  gate: PuppetMasterGate,
  result: PuppetMasterGateRunOutput,
  manifest: PuppetMasterGatePlan,
): PuppetMasterGateOutcome {
  if (result.exitCode === 0) {
    return { script: gate.script, command: gate.command, status: "pass", exitCode: 0, evidence: ["exit code 0"] }
  }
  return {
    script: gate.script,
    command: gate.command,
    status: "fail",
    exitCode: result.exitCode,
    evidence: [`command: ${gate.command.join(" ")}`, `exit code ${result.exitCode}`, ...gateEvidenceFromOutput(result.output), `declared in ${manifest.source}:${scriptLine(manifest.sourceText, gate.script)}`],
  }
}

function gateFinding(outcome: PuppetMasterGateOutcome, manifest: PuppetMasterGatePlan): AuditFinding {
  return riseFinding({
    ruleId: PM4_RULE_IDS.gateFailed,
    severity: "error",
    confidence: "confirmed",
    path: manifest.source,
    line: scriptLine(manifest.sourceText, outcome.script),
    symbol: `gate:${outcome.script}`,
    message: `native PM4 gate "${outcome.script}" failed (exit ${outcome.exitCode ?? 1})`,
    evidence: [...outcome.evidence],
  })
}

export interface RunPuppetMasterGatesOptions {
  root: string
  files: readonly SourceFile[]
  runner?: PuppetMasterGateRunner
  signal?: AbortSignal
  /** Hard deadline per gate; defaults to the runner's 15 minutes. */
  timeoutMs?: number
  /**
   * Test/embedding seam: replace the planned command for a gate. Production
   * omits it, so only `pnpm run <declared script>` is spawned.
   */
  commandFor?: (gate: PuppetMasterGate) => readonly string[]
}

/** The declared gates without running them; the report path uses this by default. */
export function planNotRunPuppetMasterGates(files: readonly SourceFile[]): PuppetMasterGateReport {
  const plan = planPuppetMasterGates(files)
  if (!plan) return { outcomes: [], findings: [], ranChecks: [], available: [], missing: [] }
  return {
    outcomes: [
      ...plan.gates.map((gate) => ({
        script: gate.script,
        command: gate.command,
        status: "not-run" as const,
        evidence: ["gate execution is opt-in: pass --puppetmaster (or runGates: true)"],
      })),
      ...plan.missing.map((script) => ({
        script,
        command: ["pnpm", "run", script] as const,
        status: "missing" as const,
        evidence: ["not declared in the project manifest (unchecked, not a pass)"],
      })),
    ],
    findings: [],
    ranChecks: [],
    available: plan.gates.map((gate) => gate.script),
    missing: plan.missing,
  }
}

/** Run the declared gates. Nothing is spawned when no gate is declared. */
export async function runPuppetMasterGates(options: RunPuppetMasterGatesOptions): Promise<PuppetMasterGateReport> {
  const plan = planPuppetMasterGates(options.files)
  if (!plan) return { outcomes: [], findings: [], ranChecks: [], available: [], missing: [] }
  const runner = options.runner ?? defaultPuppetMasterGateRunner
  const outcomes: PuppetMasterGateOutcome[] = plan.missing.map((script) => ({
    script,
    command: ["pnpm", "run", script],
    status: "missing",
    evidence: ["not declared in the project manifest (unchecked, not a pass)"],
  }))
  const findings: AuditFinding[] = []
  for (const gate of plan.gates) {
    const command = options.commandFor ? [...options.commandFor(gate)] : [...gate.command]
    const effective: PuppetMasterGate = { script: gate.script, command }
    let result: PuppetMasterGateRunOutput
    try {
      const input: PuppetMasterGateRunInput = {
        script: effective.script,
        command: effective.command,
        cwd: options.root,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      }
      result = await runner(input)
    } catch (error) {
      const reason = error instanceof PuppetMasterGateDidNotRun
        ? error.reason
        : error instanceof Error
          ? error.message
          : String(error)
      outcomes.push({ script: gate.script, command: gate.command, status: "unchecked", evidence: [`gate did not run: ${reason}`] })
      continue
    }
    const outcome = outcomeFor(effective, result, plan)
    outcomes.push(outcome)
    if (outcome.status === "fail") findings.push(gateFinding(outcome, plan))
  }
  const executed = outcomes.some((outcome) => outcome.status === "pass" || outcome.status === "fail")
  return {
    outcomes,
    findings,
    ranChecks: executed ? [PM4_RULE_IDS.gateFailed] : [],
    available: plan.gates.map((gate) => gate.script),
    missing: plan.missing,
  }
}
