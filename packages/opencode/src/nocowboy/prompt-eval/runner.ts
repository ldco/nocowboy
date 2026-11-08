/**
 * Injected model runners.
 *
 * The eval never calls a provider from tests. `ModelRunner` is the seam: the
 * script can plug a live runner in, while tests use the deterministic runner.
 *
 * The deterministic runner is a *simulator*, not a model: it answers a task iff
 * every capability the task requires is present in the composed prompt. That is
 * a real measurement of the prompt (removing a rule changes the answer), and it
 * is honest about what it is — quality metrics that need a real model
 * (`wallTimeMs`, provider tokenizer output) are reported as unavailable.
 */

import type { EvalOutcome, EvalRequest, ModelRunner } from "./types"

export namespace PromptRunners {
  /**
   * Deterministic simulated runner.
   *
   * - success = every `requires` substring is present in the composed prompt;
   * - output tokens = task's deterministic size on success, a larger repair
   *   pass on failure (a failed task costs a retry);
   * - retries/human interventions = 0 on success, 1 on failure;
   * - wall time = null (unavailable without a real model).
   */
  export function deterministic(): ModelRunner {
    return {
      id: "deterministic-v1",
      describe:
        "Simulated runner: a task succeeds iff every required capability is present in the composed prompt. Output size, retries and interventions are deterministic. Wall time and provider tokenizer counts are unavailable.",
      run(request: EvalRequest): EvalOutcome {
        const missing = request.task.requires.filter((capability) => !request.promptText.includes(capability))
        const success = missing.length === 0
        return {
          success,
          testsPassed: success,
          quality: success ? 1 : 0,
          outputTokens: success ? request.task.outputTokens : Math.round(request.task.outputTokens * 1.5),
          wallTimeMs: null,
          retries: success ? 0 : 1,
          humanInterventions: success ? 0 : 1,
          ...(success ? {} : { note: `missing capability: ${missing.join(", ")}` }),
        }
      },
    }
  }

  /**
   * A runner that always succeeds, useful for isolating token/cost changes from
   * quality changes in a gate fixture.
   */
  export function alwaysSucceeds(outputTokens = 100): ModelRunner {
    return {
      id: "always-succeeds",
      describe: "Fixture runner: every task succeeds with a fixed output size.",
      run(): EvalOutcome {
        return {
          success: true,
          testsPassed: true,
          quality: 1,
          outputTokens,
          wallTimeMs: null,
          retries: 0,
          humanInterventions: 0,
        }
      },
    }
  }
}
