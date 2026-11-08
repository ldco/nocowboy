/**
 * Eval runner: tasks × models × metrics.
 *
 * The model is injected (`ModelRunner`), tokens are measured with the
 * deterministic tokenizer, and cost is arithmetic over measured tokens and the
 * pinned per-1M-token prices. Nothing here talks to a provider.
 *
 * Cost model:
 *  - `inputTokens` = static composition + task prompt (dynamic runtime context
 *    is not statically measurable and is excluded — documented, not hidden);
 *  - the stable prefix (tools + system before the first unstable block) is
 *    billed at `cacheRead` when the model exposes a cache price, because
 *    prompt caching keeps that prefix a cache hit; everything else is billed at
 *    the full input price;
 *  - output is billed at the output price.
 */

import { PromptTokenizer } from "./tokenizer"
import type {
  Composition,
  EvalModelSpec,
  EvalReport,
  EvalSummary,
  EvalTaskSpec,
  Inventory,
  ModelRunner,
  RunResult,
} from "./types"

function compositionOf(inventory: Inventory, variant: string): Composition {
  const composition = inventory.compositions.find((item) => item.key === variant)
  if (!composition) throw new Error(`prompt-eval: no composition for prompt variant "${variant}"`)
  return composition
}

function priceTokens(input: {
  model: EvalModelSpec
  inputTokens: number
  cachedPrefixTokens: number
  outputTokens: number
}): number {
  const cached = Math.max(0, Math.min(input.cachedPrefixTokens, input.inputTokens))
  const uncached = Math.max(0, input.inputTokens - cached)
  const cacheRead = input.model.cost.cacheRead > 0 ? input.model.cost.cacheRead : input.model.cost.input
  const cost =
    (uncached * input.model.cost.input) / 1_000_000 +
    (cached * cacheRead) / 1_000_000 +
    (input.outputTokens * input.model.cost.output) / 1_000_000
  return cost
}

function summarize(runs: RunResult[], inputModelCost: Map<string, EvalModelSpec["cost"]>): EvalSummary {
  const successes = runs.filter((run) => run.success)
  const count = successes.length
  const per = (value: number) => (count === 0 ? 0 : value / count)
  const totalInput = successes.reduce((sum, run) => sum + run.inputTokens, 0)
  const totalOutput = successes.reduce((sum, run) => sum + run.outputTokens, 0)
  const totalCost = successes.reduce((sum, run) => sum + run.costUsd, 0)
  const totalCacheRead = successes.reduce((sum, run) => sum + run.cachedPrefixTokens, 0)
  const totalEffective = successes.reduce((sum, run) => {
    const model = inputModelCost.get(run.model)
    const ratio = model && model.input > 0 ? (model.cacheRead > 0 ? model.cacheRead : model.input) / model.input : 1
    const cached = Math.min(run.cachedPrefixTokens, run.inputTokens)
    return sum + (run.inputTokens - cached) + cached * ratio + run.outputTokens
  }, 0)
  return {
    runs: runs.length,
    successes: count,
    successRate: runs.length === 0 ? 0 : count / runs.length,
    inputTokensPerSuccess: per(totalInput),
    outputTokensPerSuccess: per(totalOutput),
    tokensPerSuccess: per(totalInput + totalOutput),
    effectiveTokensPerSuccess: per(totalEffective),
    costPerSuccess: per(totalCost),
    cacheReadTokensPerSuccess: per(totalCacheRead),
    retries: runs.reduce((sum, run) => sum + run.retries, 0),
    humanInterventions: runs.reduce((sum, run) => sum + run.humanInterventions, 0),
  }
}

export namespace PromptEval {
  /**
   * Run the corpus. `models` and `tasks` come from `PromptCorpus`; the model
   * runner is injected. The returned report is pure data.
   */
  export async function run(input: {
    inventory: Inventory
    models: EvalModelSpec[]
    tasks: ReadonlyArray<EvalTaskSpec>
    runner: ModelRunner
    /** Clock injection so a test can produce byte-identical reports. */
    now?: () => Date
  }): Promise<EvalReport> {
    const runs: RunResult[] = []
    for (const model of input.models) {
      const composition = compositionOf(input.inventory, model.promptVariant)
      const promptText = input.inventory.texts[model.promptVariant] ?? ""
      for (const task of input.tasks) {
        const outcome = await input.runner.run({ model, task, composition, promptText })
        const taskInput = PromptTokenizer.count(task.prompt)
        const inputTokens = composition.measuredTokens + taskInput
        const cachedPrefixTokens = Math.min(composition.stableTokens, inputTokens)
        runs.push({
          model: model.id,
          task: task.id,
          success: outcome.success,
          testsPassed: outcome.testsPassed,
          quality: outcome.quality,
          inputTokens,
          outputTokens: outcome.outputTokens,
          cachedPrefixTokens,
          costUsd: priceTokens({ model, inputTokens, cachedPrefixTokens, outputTokens: outcome.outputTokens }),
          wallTimeMs: outcome.wallTimeMs,
          retries: outcome.retries,
          humanInterventions: outcome.humanInterventions,
          ...(outcome.note ? { note: outcome.note } : {}),
        })
      }
    }

    const now = input.now ?? (() => new Date())
    return {
      version: 1,
      method: PromptTokenizer.method,
      runner: input.runner.id,
      createdAt: now().toISOString(),
      inventory: {
        compositions: input.inventory.compositions,
        promptCount: input.inventory.prompts.length,
        promptTokens: input.inventory.prompts.reduce((sum, prompt) => sum + (prompt.tokens ?? 0), 0),
      },
      models: input.models.map((model) => model.id),
      tasks: input.tasks.map((task) => task.id),
      runs,
      summary: summarize(runs, new Map(input.models.map((model) => [model.id, model.cost]))),
    }
  }
}
