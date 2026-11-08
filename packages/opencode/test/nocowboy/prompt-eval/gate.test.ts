import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { PromptCorpus } from "../../../src/nocowboy/prompt-eval/corpus"
import { PromptEval } from "../../../src/nocowboy/prompt-eval/eval"
import { PromptGate } from "../../../src/nocowboy/prompt-eval/gate"
import { PromptInventory } from "../../../src/nocowboy/prompt-eval/inventory"
import { PromptRunners } from "../../../src/nocowboy/prompt-eval/runner"
import type { EvalReport } from "../../../src/nocowboy/prompt-eval/types"

const root = resolve(import.meta.dir, "../../../../..")
const inventory = PromptInventory.build({ root })
const corpus = PromptCorpus.defaultCorpus()
const clock = () => new Date("2026-11-08T00:00:00.000Z")

async function baseline(): Promise<EvalReport> {
  return PromptEval.run({
    inventory,
    models: corpus.models,
    tasks: corpus.tasks,
    runner: PromptRunners.deterministic(),
    now: clock,
  })
}

describe("PromptGate.compare", () => {
  test("passes when nothing changed", async () => {
    const report = await baseline()
    const verdict = PromptGate.compare(report, structuredClone(report))
    expect(verdict.pass).toBe(true)
    expect(verdict.checks.every((check) => check.pass)).toBe(true)
  })

  test("fails when success rate drops", async () => {
    const report = await baseline()
    const candidate = structuredClone(report)
    candidate.summary.successRate = report.summary.successRate - 0.1
    const verdict = PromptGate.compare(report, candidate)
    expect(verdict.pass).toBe(false)
    expect(verdict.checks.find((check) => check.name.startsWith("success rate"))?.pass).toBe(false)
  })

  test("fails when tokens per successful task exceed the threshold", async () => {
    const report = await baseline()
    const candidate = structuredClone(report)
    candidate.summary.tokensPerSuccess = report.summary.tokensPerSuccess * 1.06
    const verdict = PromptGate.compare(report, candidate)
    expect(verdict.pass).toBe(false)
    expect(verdict.checks.find((check) => check.name.startsWith("tokens per"))?.pass).toBe(false)
  })

  test("passes a small token increase inside the threshold", async () => {
    const report = await baseline()
    const candidate = structuredClone(report)
    candidate.summary.tokensPerSuccess = report.summary.tokensPerSuccess * 1.01
    expect(PromptGate.compare(report, candidate).pass).toBe(true)
  })

  test("fails when a task that passed now fails", async () => {
    const report = await baseline()
    const candidate = structuredClone(report)
    const first = candidate.runs[0]!
    first.success = false
    const verdict = PromptGate.compare(report, candidate)
    expect(verdict.pass).toBe(false)
    expect(verdict.regressedTasks).toContain(`${first.model}::${first.task}`)
  })

  test("cost is informational and does not fail the gate", async () => {
    const report = await baseline()
    const candidate = structuredClone(report)
    candidate.summary.costPerSuccess = report.summary.costPerSuccess * 3
    const verdict = PromptGate.compare(report, candidate)
    expect(verdict.pass).toBe(true)
    const cost = verdict.checks.find((check) => check.name.startsWith("cost per"))
    expect(cost?.pass).toBe(false)
    expect(cost?.informational).toBe(true)
  })
})
