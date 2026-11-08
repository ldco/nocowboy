import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PromptCorpus } from "../../../src/nocowboy/prompt-eval/corpus"
import { PromptEval } from "../../../src/nocowboy/prompt-eval/eval"
import { PromptInventory } from "../../../src/nocowboy/prompt-eval/inventory"
import { PromptReport, REPORT_VERSION } from "../../../src/nocowboy/prompt-eval/report"
import { PromptRunners } from "../../../src/nocowboy/prompt-eval/runner"

const root = resolve(import.meta.dir, "../../../../..")
const inventory = PromptInventory.build({ root })
const corpus = PromptCorpus.defaultCorpus()

async function report() {
  return PromptEval.run({
    inventory,
    models: corpus.models,
    tasks: corpus.tasks,
    runner: PromptRunners.deterministic(),
    now: () => new Date("2026-11-08T00:00:00.000Z"),
  })
}

describe("PromptReport", () => {
  test("round-trips a report through disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prompt-eval-"))
    try {
      const path = join(dir, "baseline.json")
      const original = await report()
      PromptReport.write(path, original)
      const loaded = PromptReport.read(path)
      expect(loaded.version).toBe(REPORT_VERSION)
      expect(loaded.summary).toEqual(original.summary)
      expect(loaded.runs.length).toBe(original.runs.length)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("rejects a malformed baseline instead of comparing against zeros", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prompt-eval-"))
    try {
      const path = join(dir, "bad.json")
      PromptReport.writeJson(path, { version: 1, summary: {}, runs: [] })
      expect(() => PromptReport.read(path)).toThrow(/summary\.runs/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("renders summary, inventory and gate output", async () => {
    const original = await report()
    expect(PromptReport.renderSummary(original)).toContain("success rate: 100.00%")
    const inventoryText = PromptReport.renderInventory(inventory)
    expect(inventoryText).toContain("stable prefix")
    expect(inventoryText).toContain("not statically measurable")
    const verdict = {
      pass: true,
      policy: { maxTokenIncreaseRatio: 0.05, maxSuccessDropPp: 0 },
      checks: [],
      regressedTasks: [],
    }
    expect(PromptReport.renderGate(verdict)).toContain("PASS")
  })
})
