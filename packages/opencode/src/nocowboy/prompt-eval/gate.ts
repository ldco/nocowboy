/**
 * Prompt regression gate.
 *
 * A prompt change may not:
 *  - reduce the success rate beyond `maxSuccessDropPp` percentage points;
 *  - increase tokens per successful task beyond `maxTokenIncreaseRatio`;
 *  - turn a task that succeeded in the baseline into a failure.
 *
 * Cost per successful task is reported as an informational check: the gate can
 * pass while cost improves (cache reads) or degrades (a deliberate quality
 * trade-off). Tokens and success are the hard gate, matching the roadmap AC.
 */

import type { EvalReport, GateCheck, GatePolicy, GateVerdict } from "./types"

export const DEFAULT_POLICY: GatePolicy = {
  maxTokenIncreaseRatio: 0.05,
  maxSuccessDropPp: 0,
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export namespace PromptGate {
  export function compare(baseline: EvalReport, candidate: EvalReport, policy: GatePolicy = DEFAULT_POLICY): GateVerdict {
    const checks: GateCheck[] = []
    const baselineSuccessPp = baseline.summary.successRate * 100
    const candidateSuccessPp = candidate.summary.successRate * 100

    checks.push({
      name: "success rate (pp)",
      baseline: round(baselineSuccessPp, 2),
      candidate: round(candidateSuccessPp, 2),
      pass: candidateSuccessPp >= baselineSuccessPp - policy.maxSuccessDropPp,
      detail: `candidate must not drop more than ${policy.maxSuccessDropPp}pp`,
    })

    const tokenLimit = baseline.summary.tokensPerSuccess * (1 + policy.maxTokenIncreaseRatio)
    checks.push({
      name: "tokens per successful task",
      baseline: round(baseline.summary.tokensPerSuccess),
      candidate: round(candidate.summary.tokensPerSuccess),
      pass: candidate.summary.tokensPerSuccess <= tokenLimit,
      detail: `candidate must be <= ${round(tokenLimit)} (+${policy.maxTokenIncreaseRatio * 100}%)`,
    })

    // Informational: cost can move independently of raw tokens because cached
    // prefixes are billed at the cache-read price.
    checks.push({
      name: "cost per successful task (USD, informational)",
      baseline: round(baseline.summary.costPerSuccess, 8),
      candidate: round(candidate.summary.costPerSuccess, 8),
      pass: candidate.summary.costPerSuccess <= baseline.summary.costPerSuccess,
      detail: "reported for token-budget visibility; not a hard gate",
      informational: true,
    })

    const baselineByKey = new Map(baseline.runs.map((run) => [`${run.model}::${run.task}`, run.success]))
    const regressedTasks = candidate.runs
      .filter((run) => baselineByKey.get(`${run.model}::${run.task}`) === true && !run.success)
      .map((run) => `${run.model}::${run.task}`)

    checks.push({
      name: "no regressed task",
      baseline: baseline.runs.filter((run) => run.success).length,
      candidate: candidate.runs.filter((run) => run.success).length,
      pass: regressedTasks.length === 0,
      detail: regressedTasks.length === 0 ? "no task that passed before fails now" : `regressed: ${regressedTasks.join(", ")}`,
    })

    // Only the hard checks decide the verdict: success, tokens, regressed tasks.
    const hard = checks.filter((check) => check.informational !== true)
    return { pass: hard.every((check) => check.pass), policy, checks, regressedTasks }
  }
}
