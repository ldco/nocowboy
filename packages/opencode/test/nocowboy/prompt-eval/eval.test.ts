import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { PromptCorpus } from "../../../src/nocowboy/prompt-eval/corpus"
import { PromptEval } from "../../../src/nocowboy/prompt-eval/eval"
import { PromptInventory } from "../../../src/nocowboy/prompt-eval/inventory"
import { PromptRunners } from "../../../src/nocowboy/prompt-eval/runner"
import { decideBudget, evaluateBudget } from "../../../src/nocowboy/budget"
import type { Inventory } from "../../../src/nocowboy/prompt-eval/types"

const root = resolve(import.meta.dir, "../../../../..")
const inventory = PromptInventory.build({ root })
const corpus = PromptCorpus.defaultCorpus()
const clock = () => new Date("2026-11-08T00:00:00.000Z")

function run(evalInventory: Inventory = inventory) {
  return PromptEval.run({
    inventory: evalInventory,
    models: corpus.models,
    tasks: corpus.tasks,
    runner: PromptRunners.deterministic(),
    now: clock,
  })
}

describe("PromptEval.run", () => {
  test("covers tasks × models", async () => {
    const report = await run()
    expect(report.runs.length).toBe(corpus.models.length * corpus.tasks.length)
    expect(report.models.length).toBe(3)
    expect(report.tasks.length).toBe(6)
  })

  test("is byte-for-byte deterministic with a fixed clock", async () => {
    const first = await run()
    const second = await run()
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
  })

  test("the current prompts solve every corpus task", async () => {
    const report = await run()
    expect(report.summary.successRate).toBe(1)
    expect(report.summary.successes).toBe(report.summary.runs)
  })

  test("measures tokens and cost per successful task", async () => {
    const report = await run()
    expect(report.summary.tokensPerSuccess).toBeGreaterThan(0)
    expect(report.summary.inputTokensPerSuccess).toBeGreaterThan(0)
    expect(report.summary.outputTokensPerSuccess).toBeGreaterThan(0)
    expect(report.summary.costPerSuccess).toBeGreaterThan(0)
    expect(report.summary.effectiveTokensPerSuccess).toBeGreaterThan(0)
    // The measurable caching improvement: effective (full-price-equivalent)
    // tokens are far below raw tokens because the stable prefix is cache reads.
    expect(report.summary.effectiveTokensPerSuccess).toBeLessThan(report.summary.tokensPerSuccess)
    for (const result of report.runs) {
      expect(result.costUsd).toBeGreaterThan(0)
      expect(result.inputTokens).toBeGreaterThan(result.cachedPrefixTokens)
    }
  })

  test("reports the cacheable stable prefix per successful task", async () => {
    const report = await run()
    expect(report.summary.cacheReadTokensPerSuccess).toBeGreaterThan(0)
    for (const result of report.runs) {
      expect(result.cachedPrefixTokens).toBeGreaterThan(0)
    }
  })

  test("a prompt that loses a required capability fails the task", async () => {
    const broken: Inventory = {
      ...inventory,
      texts: Object.fromEntries(Object.entries(inventory.texts).map(([key, value]) => [key, value.replace("Verify before declaring done", "finish somehow")])),
    }
    const report = await run(broken)
    expect(report.summary.successRate).toBeLessThan(1)
    expect(report.runs.some((result) => result.task === "honest-completion" && !result.success)).toBe(true)
    const failed = report.runs.find((result) => result.task === "honest-completion" && !result.success)
    expect(failed?.retries).toBe(1)
    expect(failed?.humanInterventions).toBe(1)
  })

  test("reuses the real budget accounting instead of a parallel cost gate", async () => {
    const report = await run()
    const evaluation = evaluateBudget({
      costUsd: report.summary.costPerSuccess,
      tokens: report.summary.tokensPerSuccess,
      budget: { max_cost_usd: 1, max_tokens: 100_000 },
    })
    expect(evaluation.status).toBe("ok")
    expect(decideBudget(evaluation, { max_cost_usd: 1 })).toBe("allow")
  })

  test("wall time is unavailable rather than invented", async () => {
    const report = await run()
    for (const result of report.runs) expect(result.wallTimeMs).toBeNull()
  })
})
