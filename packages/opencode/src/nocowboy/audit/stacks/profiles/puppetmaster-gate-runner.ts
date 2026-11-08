/**
 * PuppetMaster 4 gate runner seam.
 *
 * Production spawns only `pnpm run <declared script>`; tests may inject their
 * own runner. The contract distinguishes two outcomes that must never be
 * conflated:
 *
 *   - the gate **ran** and exited — `{ exitCode, output }`, including non-zero;
 *   - the gate **did not run** — spawn failure, abort or deadline — a typed
 *     `PuppetMasterGateDidNotRun`, mapped to `unchecked`, never to a defect.
 *
 * A real non-zero exit is obtained without `nothrow` from `Process.run`:
 * `RunFailedError` carries the code and output. Output is real, capped and
 * ANSI-stripped, never guessed.
 */

import { Process, RunFailedError } from "../../../../util/process"

interface PuppetMasterGateRunInputBase {
  script: string
  command: readonly string[]
  cwd: string
  signal?: AbortSignal
  /** Hard deadline for this gate; defaults to 15 minutes. */
  timeoutMs?: number
}

export type PuppetMasterGateRunInput = PuppetMasterGateRunInputBase

export interface PuppetMasterGateRunOutput {
  exitCode: number
  output: string
}

export type PuppetMasterGateRunner = (input: PuppetMasterGateRunInput) => Promise<PuppetMasterGateRunOutput>

/** The gate did not execute: spawn failure, abort or timeout. Never a defect. */
export class PuppetMasterGateDidNotRun extends Error {
  readonly reason: string

  constructor(reason: string) {
    super(reason)
    this.name = "PuppetMasterGateDidNotRun"
    this.reason = reason
  }
}

const DEFAULT_GATE_TIMEOUT_MS = 15 * 60 * 1000
const MAX_EVIDENCE_LINES = 20
const MAX_EVIDENCE_LINE = 500
const ANSI = /\u001b\[[0-9;]*m/g

function outputOf(stdout: Buffer, stderr: Buffer): string {
  return `${stdout.toString("utf-8")}\n${stderr.toString("utf-8")}`.trim()
}

/**
 * The real pnpm runner with a real deadline. The abort controller is the
 * deadline: `Process.run`'s `timeout` option only arms the SIGKILL escalation
 * window after an abort, so the deadline must be enforced here.
 */
export async function defaultPuppetMasterGateRunner(
  input: PuppetMasterGateRunInput,
): Promise<PuppetMasterGateRunOutput> {
  if (input.signal?.aborted) throw new PuppetMasterGateDidNotRun("gate was aborted before it started")
  const timeoutMs = input.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = () => controller.abort()
  input.signal?.addEventListener("abort", onAbort, { once: true })
  try {
    const result = await Process.run([...input.command], {
      cwd: input.cwd,
      abort: controller.signal,
      kill: "SIGKILL",
      timeout: 1_000,
    })
    if (timedOut) throw new PuppetMasterGateDidNotRun(`gate exceeded the ${timeoutMs}ms deadline`)
    if (input.signal?.aborted) throw new PuppetMasterGateDidNotRun("gate was aborted")
    return { exitCode: result.code, output: outputOf(result.stdout, result.stderr) }
  } catch (error) {
    if (error instanceof PuppetMasterGateDidNotRun) throw error
    if (timedOut) throw new PuppetMasterGateDidNotRun(`gate exceeded the ${timeoutMs}ms deadline`)
    if (input.signal?.aborted) throw new PuppetMasterGateDidNotRun("gate was aborted")
    if (error instanceof RunFailedError) {
      return { exitCode: error.code, output: outputOf(error.stdout, error.stderr) }
    }
    throw new PuppetMasterGateDidNotRun(error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onAbort)
  }
}

/** Capped real output lines, prefixed so the report never mistakes them for prose. */
export function gateEvidenceFromOutput(output: string): string[] {
  const lines = output
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
  if (lines.length === 0) return ["output: <empty>"]
  return lines
    .slice(-MAX_EVIDENCE_LINES)
    .map((line) => `output: ${line.length > MAX_EVIDENCE_LINE ? `${line.slice(0, MAX_EVIDENCE_LINE)}…` : line}`)
}
