import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { PromptInventory, PROVIDER_VARIANTS } from "../../../src/nocowboy/prompt-eval/inventory"
import { PromptTokenizer } from "../../../src/nocowboy/prompt-eval/tokenizer"

const root = resolve(import.meta.dir, "../../../../..")
const inventory = PromptInventory.build({ root })

describe("PromptInventory.build", () => {
  test("inventories every provider prompt and the agent prompts", () => {
    const providerPrompts = inventory.prompts.filter((item) => item.category === "provider")
    const agentPrompts = inventory.prompts.filter((item) => item.category === "agent")
    expect(providerPrompts.length).toBeGreaterThanOrEqual(16)
    expect(agentPrompts.length).toBeGreaterThanOrEqual(5)
    for (const prompt of inventory.prompts) {
      expect(prompt.status).toBe("measured")
      expect(prompt.tokens ?? 0).toBeGreaterThan(0)
    }
  })

  test("builds one composition per selectable provider prompt", () => {
    expect(inventory.compositions.map((item) => item.key).sort()).toEqual(PROVIDER_VARIANTS.map((item) => item.file).sort())
  })

  test("a composition contains every static category with measured tokens", () => {
    const composition = inventory.compositions.find((item) => item.key === "anthropic")
    expect(composition).toBeDefined()
    const categories = new Set(composition!.shares.map((share) => share.category))
    for (const category of ["provider", "identity", "instructions", "rules", "tools"] as const) {
      expect(categories.has(category)).toBe(true)
    }
    const sum = composition!.shares.reduce((total, share) => total + share.tokens, 0)
    expect(sum).toBe(composition!.measuredTokens)
    expect(composition!.shares.reduce((total, share) => total + share.share, 0)).toBeCloseTo(1, 6)
  })

  test("stable prefix is the whole measured static composition", () => {
    for (const composition of inventory.compositions) {
      expect(composition.stableTokens).toBeGreaterThan(0)
      expect(composition.stableTokens).toBe(composition.measuredTokens)
    }
  })

  test("dynamic categories are marked unavailable, never estimated", () => {
    for (const id of ["dynamic.skills", "dynamic.mcp", "dynamic.memory", "dynamic.retrieved", "dynamic.conversation"]) {
      const item = inventory.unavailable.find((source) => source.id === id)
      expect(item?.status).toBe("unavailable")
      expect(item?.tokens).toBeNull()
      expect(item?.detail.length ?? 0).toBeGreaterThan(0)
    }
    const toolOutput = inventory.unavailable.find((source) => source.id === "dynamic.tool_output")
    expect(toolOutput?.status).toBe("budgeted")
    expect(toolOutput?.tokens).toBe(PromptTokenizer.count("x".repeat(50 * 1024)))
  })

  test("composed text contains the real anchors, so the eval is grounded in the prompt", () => {
    for (const composition of inventory.compositions) {
      const text = inventory.texts[composition.key] ?? ""
      expect(text).toContain("You are NoCowboy")
      expect(text).toContain("Verify before declaring done")
      expect(text.length).toBeGreaterThan(composition.measuredTokens * 3)
    }
  })
})
