/**
 * Persistence and human-readable rendering for prompt eval reports.
 *
 * Reports are plain JSON so a baseline can be committed and diffed. The reader
 * validates the shape instead of trusting the file: a malformed baseline must
 * fail loudly, not silently compare against zeros.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { Composition, EvalReport, GateVerdict, Inventory } from "./types"

export const REPORT_VERSION = 1

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function assertSummary(value: unknown, path: string): void {
  if (!isRecord(value)) throw new Error(`prompt-eval: ${path} has no summary object`)
  for (const field of ["runs", "successes", "successRate", "tokensPerSuccess", "costPerSuccess"]) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field])) {
      throw new Error(`prompt-eval: ${path}.summary.${field} must be a finite number`)
    }
  }
}

export namespace PromptReport {
  export const DEFAULT_BASELINE = "scripts/prompt-eval/baseline.json"
  export const DEFAULT_OUT_DIR = ".nocowboy/prompt-eval"

  export function write(path: string, report: EvalReport): void {
    writeJson(path, report)
  }

  export function writeJson(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf-8")
  }

  export function read(path: string): EvalReport {
    const report = readJson(path)
    if (!isRecord(report)) throw new Error(`prompt-eval: ${path} is not a JSON object`)
    if (report.version !== REPORT_VERSION) {
      throw new Error(`prompt-eval: ${path} version ${String(report.version)} is not ${REPORT_VERSION}`)
    }
    assertSummary(report.summary, path)
    if (!Array.isArray(report.runs)) throw new Error(`prompt-eval: ${path}.runs must be an array`)
    return report as unknown as EvalReport
  }

  export function readJson(path: string): unknown {
    return JSON.parse(readFileSync(path, "utf-8")) as unknown
  }

  export function renderSummary(report: EvalReport): string {
    const summary = report.summary
    const lines = [
      `runner: ${report.runner}  method: ${report.method}`,
      `runs: ${summary.runs}  successes: ${summary.successes}  success rate: ${(summary.successRate * 100).toFixed(2)}%`,
      `tokens/success: ${summary.tokensPerSuccess.toFixed(1)} (input ${summary.inputTokensPerSuccess.toFixed(1)} / output ${summary.outputTokensPerSuccess.toFixed(1)})`,
      `cache-read tokens/success: ${summary.cacheReadTokensPerSuccess.toFixed(1)}`,
      `effective tokens/success: ${summary.effectiveTokensPerSuccess.toFixed(1)}`,
      `cost/success: $${summary.costPerSuccess.toFixed(6)}`,
      `retries: ${summary.retries}  human interventions: ${summary.humanInterventions}`,
    ]
    return lines.join("\n")
  }

  export function renderComposition(composition: Composition): string {
    const lines = [`composition ${composition.key} (${composition.promptFile})`]
    lines.push(`  measured: ${composition.measuredTokens} tok  stable prefix: ${composition.stableTokens} tok  budgeted: ${composition.budgetedTokens} tok`)
    for (const share of composition.shares) {
      lines.push(`  ${share.category.padEnd(13)} ${String(share.tokens).padStart(7)} tok  ${(share.share * 100).toFixed(1)}%`)
    }
    return lines.join("\n")
  }

  export function renderInventory(inventory: Inventory): string {
    const lines = [`prompts: ${inventory.prompts.length} files, ${inventory.prompts.reduce((sum, p) => sum + (p.tokens ?? 0), 0)} tok total`]
    for (const composition of inventory.compositions) {
      lines.push("")
      lines.push(renderComposition(composition))
    }
    if (inventory.unavailable.length > 0) {
      lines.push("")
      lines.push("not statically measurable:")
      for (const item of inventory.unavailable) {
        lines.push(`  ${item.category}: ${item.status}${item.tokens === null ? "" : ` (${item.tokens} tok budget)`} — ${item.detail}`)
      }
    }
    return lines.join("\n")
  }

  export function renderGate(verdict: GateVerdict): string {
    const lines = [`prompt eval gate: ${verdict.pass ? "PASS" : "FAIL"}`]
    for (const check of verdict.checks) {
      lines.push(`  ${check.pass ? "ok  " : "FAIL"} ${check.name}: ${check.baseline} -> ${check.candidate} (${check.detail})`)
    }
    return lines.join("\n")
  }
}
