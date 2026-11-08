import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { ProviderTest } from "../../fake/provider"
import { ModelID, ProviderID } from "../../../src/provider/schema"
import { ProviderTransform } from "../../../src/provider/transform"
import { PromptCorpus } from "../../../src/nocowboy/prompt-eval/corpus"
import { PromptEval } from "../../../src/nocowboy/prompt-eval/eval"
import { PromptInventory } from "../../../src/nocowboy/prompt-eval/inventory"
import { PromptRunners } from "../../../src/nocowboy/prompt-eval/runner"
import type { EvalModelSpec } from "../../../src/nocowboy/prompt-eval/types"
import type { ModelMessage } from "ai"

const root = resolve(import.meta.dir, "../../../../..")
const inventory = PromptInventory.build({ root })
const corpus = PromptCorpus.defaultCorpus()

describe("explicit prompt caching", () => {
  test("the cache breakpoint covers the two stable system messages, not the dynamic tail", () => {
    const model = ProviderTest.model({
      providerID: ProviderID.make("anthropic"),
      id: ModelID.make("claude-sonnet-4-6"),
      api: { id: "claude-sonnet-4-6", url: "https://api.anthropic.com", npm: "@ai-sdk/anthropic" },
    })
    const messages: ModelMessage[] = [
      { role: "system", content: "stable header (soul + provider + instructions + rules)" },
      { role: "system", content: "stable anchors (identity + critical rules + role)" },
      { role: "system", content: "dynamic environment (date, git, repomap, memory, handoff)" },
      { role: "user", content: "do the task" },
    ]

    const result = ProviderTransform.message(messages, model, {})
    const systems = result.filter((message) => message.role === "system")
    expect(systems).toHaveLength(3)
    const first = systems[0] as { providerOptions?: { anthropic?: { cacheControl?: unknown } } }
    const second = systems[1] as { providerOptions?: { anthropic?: { cacheControl?: unknown } } }
    const third = systems[2] as { providerOptions?: unknown }
    expect(first.providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
    expect(second.providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
    expect(third.providerOptions).toBeUndefined()
  })

  test("the stable prefix is a real share of the composition", () => {
    for (const composition of inventory.compositions) {
      expect(composition.stableTokens).toBe(composition.measuredTokens)
      expect(composition.stableTokens).toBeGreaterThan(1000)
    }
  })

  test("cache-read pricing produces a measured saving at unchanged tokens and success", async () => {
    const cached = corpus.models[0]!
    const uncached: EvalModelSpec = { ...cached, cost: { ...cached.cost, cacheRead: 0 } }
    const clock = () => new Date("2026-11-08T00:00:00.000Z")
    const withCache = await PromptEval.run({
      inventory,
      models: [cached],
      tasks: corpus.tasks,
      runner: PromptRunners.deterministic(),
      now: clock,
    })
    const withoutCache = await PromptEval.run({
      inventory,
      models: [uncached],
      tasks: corpus.tasks,
      runner: PromptRunners.deterministic(),
      now: clock,
    })
    expect(withCache.summary.tokensPerSuccess).toBe(withoutCache.summary.tokensPerSuccess)
    expect(withCache.summary.successRate).toBe(withoutCache.summary.successRate)
    expect(withCache.summary.costPerSuccess).toBeLessThan(withoutCache.summary.costPerSuccess)
    const saving = 1 - withCache.summary.costPerSuccess / withoutCache.summary.costPerSuccess
    expect(saving).toBeGreaterThan(0.8)
  })
})
