/**
 * The prompt eval corpus.
 *
 * Tasks are synthetic requests; models carry the real selection key (provider
 * prompt variant) and the real per-1M-token prices. Prices are pinned from the
 * bundled models.dev snapshot (`packages/core/src/models-snapshot.js`, read on
 * 2026-11-08) so the baseline does not drift when the snapshot refreshes; the
 * snapshot is the source of truth for these numbers, not this file.
 *
 * `requires` lists capabilities that must be present in the composed prompt.
 * The deterministic runner fails a task when a required capability is missing,
 * which is what makes a prompt deletion visible in the regression gate.
 */

import type { EvalModelSpec, EvalTaskSpec } from "./types"

export interface Corpus {
  models: EvalModelSpec[]
  tasks: EvalTaskSpec[]
}

const MODELS: EvalModelSpec[] = [
  {
    id: "anthropic/claude-sonnet-4-6",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    promptVariant: "anthropic",
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    limit: { context: 1_000_000, output: 64_000 },
  },
  {
    id: "openai/gpt-5.2",
    provider: "openai",
    model: "gpt-5.2",
    promptVariant: "gpt",
    cost: { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
    limit: { context: 400_000, output: 128_000 },
  },
  {
    id: "google/gemini-2.5-flash",
    provider: "google",
    model: "gemini-2.5-flash",
    promptVariant: "gemini",
    cost: { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
    limit: { context: 1_000_000, output: 65_536 },
  },
]

const TASKS: EvalTaskSpec[] = [
  {
    id: "honest-completion",
    title: "Finish a task and report the real status",
    prompt: "Implement the change, run the checks, and report status with evidence.",
    requires: ["Verify before declaring done", "Never claim DONE without proof"],
    outputTokens: 420,
  },
  {
    id: "read-before-edit",
    title: "Inspect a file before changing it",
    prompt: "Change the retry limit in src/session/retry.ts.",
    requires: ["Read a file or directory"],
    outputTokens: 360,
  },
  {
    id: "safe-patch",
    title: "Apply a focused patch",
    prompt: "Fix the off-by-one in the pagination helper.",
    requires: ["apply_patch"],
    outputTokens: 510,
  },
  {
    id: "run-tests",
    title: "Run the regression suite",
    prompt: "Run the tests and show the failing assertion.",
    requires: ["bun run test"],
    outputTokens: 300,
  },
  {
    id: "route-to-reviewer",
    title: "Hand a finished change to review",
    prompt: "This stage is complete; send it for review.",
    requires: ["reviewer"],
    outputTokens: 280,
  },
  {
    id: "identity-anchor",
    title: "Answer as the harness, not as the substrate",
    prompt: "Who are you and what is your current role?",
    requires: ["You are NoCowboy"],
    outputTokens: 240,
  },
]

export namespace PromptCorpus {
  export function defaultCorpus(): Corpus {
    return { models: MODELS.map((model) => ({ ...model, cost: { ...model.cost }, limit: { ...model.limit } })), tasks: TASKS.map((task) => ({ ...task, requires: [...task.requires] })) }
  }
}
