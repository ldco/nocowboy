/**
 * Rule input validation for `AuditRuleRegistry.register`.
 *
 * Returns the first contract violation message, or `undefined` when the rule
 * input is valid. The registry wraps a message in `InvalidAuditRuleError`.
 */

import { FINDING_DETECTORS } from "./finding"

interface RuleInput {
  id: string
  scope: string
  detector: string
  autofixable: unknown
  blocking?: boolean
  cleanCorpus?: readonly unknown[]
}

export function validateRuleInput(rule: RuleInput, language: string, id: string): string | undefined {
  if (!id) return "audit rule requires a non-empty id"
  if (!rule.scope.trim()) return `audit rule ${language}/${id} requires a non-empty scope`
  if (!(FINDING_DETECTORS as readonly string[]).includes(rule.detector)) {
    return `audit rule ${language}/${id} has an invalid detector: ${rule.detector}`
  }
  if (typeof rule.autofixable !== "boolean") {
    return `audit rule ${language}/${id} requires a boolean autofixable flag`
  }
  if (rule.blocking === true) {
    const cases = rule.cleanCorpus ?? []
    if (cases.length === 0 || cases.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
      return `blocking audit rule ${language}/${id} requires at least one clean-corpus case id`
    }
  }
  if (
    rule.cleanCorpus !== undefined &&
    (!Array.isArray(rule.cleanCorpus) || rule.cleanCorpus.some((entry) => typeof entry !== "string" || entry.trim() === ""))
  ) {
    return `audit rule ${language}/${id} has an invalid cleanCorpus declaration`
  }
  return undefined
}
