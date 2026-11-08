#!/usr/bin/env bun
/**
 * One command for the prompt eval:
 *
 *   bun scripts/prompt-eval.ts                 # run, persist .nocowboy/prompt-eval/latest.json
 *   bun scripts/prompt-eval.ts --write-baseline # also write scripts/prompt-eval/baseline.json
 *   bun scripts/prompt-eval.ts --gate           # compare against the baseline, exit 1 on regression
 *   bun scripts/prompt-eval.ts --no-cache       # counterfactual: no stable-prefix cache reads
 *
 * No network and no real model: the deterministic runner is injected. Numbers
 * are measured with the documented method from `PromptTokenizer`.
 */

import { join, resolve } from "node:path"
import {
  DEFAULT_POLICY,
  PromptCorpus,
  PromptEval,
  PromptGate,
  PromptInventory,
  PromptReport,
  PromptRunners,
} from "../packages/opencode/src/nocowboy/prompt-eval/index"

const root = resolve(import.meta.dir, "..")
const argv = process.argv.slice(2)
const flag = (name: string) => argv.includes(`--${name}`)

function option(name: string, fallback: string): string {
  const index = argv.indexOf(`--${name}`)
  if (index < 0) return fallback
  const value = argv[index + 1]
  return value && !value.startsWith("--") ? value : fallback
}

const outDir = resolve(root, option("out", PromptReport.DEFAULT_OUT_DIR))
const baselinePath = resolve(root, option("baseline", PromptReport.DEFAULT_BASELINE))
const writeBaseline = flag("write-baseline")
const gate = flag("gate")
const noCache = flag("no-cache")

const corpus = PromptCorpus.defaultCorpus()
if (noCache) {
  for (const model of corpus.models) model.cost.cacheRead = 0
}
const inventory = PromptInventory.build({ root })
const runner = PromptRunners.deterministic()
const report = await PromptEval.run({
  inventory,
  models: corpus.models,
  tasks: corpus.tasks,
  runner,
})

console.log(PromptReport.renderInventory(inventory))
console.log("")
console.log(PromptReport.renderSummary(report))

// Cache saving: stable prefix tokens billed at cache-read instead of full input.
console.log("")
console.log("stable-prefix cache saving (per turn, steady-state cache hit):")
for (const model of corpus.models) {
  const composition = inventory.compositions.find((item) => item.key === model.promptVariant)
  if (!composition) continue
  const fullPrice = (model.cost.input - (model.cost.cacheRead > 0 ? model.cost.cacheRead : model.cost.input)) / 1_000_000
  const saving = composition.stableTokens * fullPrice
  const basePrice = (model.cost.input * composition.stableTokens) / 1_000_000
  const percent = basePrice === 0 ? 0 : (saving / basePrice) * 100
  console.log(
    `  ${model.id.padEnd(28)} ${String(composition.stableTokens).padStart(6)} cached tok  saves $${saving.toFixed(6)}/turn (${percent.toFixed(1)}% of stable input)`,
  )
}

PromptReport.write(join(outDir, "latest.json"), report)
console.log("")
console.log(`report: ${join(outDir, "latest.json")}`)

if (writeBaseline) {
  PromptReport.write(baselinePath, report)
  console.log(`baseline: ${baselinePath}`)
}

if (gate) {
  const baseline = PromptReport.read(baselinePath)
  const verdict = PromptGate.compare(baseline, report, DEFAULT_POLICY)
  PromptReport.writeJson(join(outDir, "gate.json"), verdict)
  console.log("")
  console.log(PromptReport.renderGate(verdict))
  console.log(`gate result: ${join(outDir, "gate.json")}`)
  if (!verdict.pass) process.exit(1)
}
