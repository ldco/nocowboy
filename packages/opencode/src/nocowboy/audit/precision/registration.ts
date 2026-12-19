/**
 * Blocking-rule registration gate.
 *
 * `AuditRuleRegistry.register` already refuses a blocking rule that does not
 * declare a clean-corpus case id. That is a shape check. This gate is the
 * substantive one: it proves every declared case exists, is marked clean, and
 * stays clean when the rule actually runs. It also rejects the reverse mistake
 * — a registered blocking rule that bypassed the policy catalog.
 *
 * The precision tests call this with the real corpus; a new blocking rule
 * cannot land without a green clean-corpus case.
 */

import type { AuditRuleRegistry } from "../registry"
import { BLOCKING_RULE_POLICY, ruleLabel, type BlockingRuleSpec } from "./policy"
import type { CorpusCase } from "./corpus"
import type { CorpusScan } from "./scan"

export class PrecisionGateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PrecisionGateError"
  }
}

interface BlockingCoverageOptions {
  policy?: readonly BlockingRuleSpec[]
  cases?: readonly CorpusCase[]
}

function findingRuleCounts(scan: CorpusScan, caseIds: ReadonlySet<string>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const entry of scan.findings) {
    if (!caseIds.has(entry.caseId)) continue
    counts.set(entry.finding.ruleId, (counts.get(entry.finding.ruleId) ?? 0) + 1)
  }
  return counts
}

function validateSpec(
  spec: BlockingRuleSpec,
  registry: AuditRuleRegistry,
  scan: CorpusScan,
  byId: ReadonlyMap<string, CorpusCase>,
): void {
  const rule = registry.get(spec.language, spec.ruleId)
  const label = ruleLabel(spec.language, spec.ruleId)
  if (!rule) throw new PrecisionGateError(`blocking rule ${label} is not registered`)
  if (rule.blocking !== true) {
    throw new PrecisionGateError(`rule ${label} is in the blocking policy but registered without blocking: true`)
  }
  if (spec.cleanCorpus.length === 0) {
    throw new PrecisionGateError(`blocking rule ${label} declares no clean-corpus case`)
  }
  const caseIds = new Set<string>()
  for (const id of spec.cleanCorpus) {
    const corpusCase = byId.get(id)
    if (!corpusCase) {
      throw new PrecisionGateError(`blocking rule ${label} references unknown clean-corpus case "${id}"`)
    }
    if (corpusCase.verdict !== "clean") {
      throw new PrecisionGateError(`blocking rule ${label} references "${id}", which is not a clean case`)
    }
    if (spec.language !== "any" && corpusCase.language !== spec.language) {
      throw new PrecisionGateError(
        `blocking rule ${label} references "${id}" for language ${corpusCase.language}`,
      )
    }
    caseIds.add(id)
  }
  const hits = findingRuleCounts(scan, caseIds).get(spec.ruleId) ?? 0
  if (hits > spec.fpBudget) {
    throw new PrecisionGateError(
      `blocking rule ${label} produced ${hits} finding(s) on its clean-corpus cases (budget ${spec.fpBudget})`,
    )
  }
}

/**
 * Prove every blocking rule has clean-corpus evidence that passes.
 *
 * Throws `PrecisionGateError` on the first violation; the message names the
 * rule and what is missing, so CI output is actionable without reading this
 * file.
 */
export function assertBlockingCoverage(
  registry: AuditRuleRegistry,
  scan: CorpusScan,
  options: BlockingCoverageOptions = {},
): void {
  const policy = options.policy ?? BLOCKING_RULE_POLICY
  const cases = options.cases ?? scan.cases
  const byId = new Map(cases.map((entry) => [entry.id, entry]))

  for (const spec of policy) validateSpec(spec, registry, scan, byId)

  const declared = new Set(policy.map((entry) => `${entry.language}\u0000${entry.ruleId}`))
  for (const rule of registry.rules()) {
    if (rule.blocking !== true) continue
    if (declared.has(`${rule.language}\u0000${rule.id}`)) continue
    throw new PrecisionGateError(
      `rule ${ruleLabel(rule.language, rule.id)} is registered as blocking but is absent from the precision policy`,
    )
  }
}
