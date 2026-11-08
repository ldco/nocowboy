/**
 * Table-driven config adapter.
 *
 * The container, orchestration and CI adapters need structure (blocks, lists,
 * service context). The remaining devops tools are line-oriented configs: a
 * daemon setting, a Terraform attribute, a SOPS recipient. This factory keeps
 * those adapters to a declarative rule table instead of a copy of the match
 * loop, while every rule still produces the same `infraFinding` with
 * `file:line` plus the documented config check.
 *
 * A rule is one of two shapes:
 * - `match`: a line that proves the defect (repeatable; one finding per line);
 * - `require`: a structural marker whose absence proves the defect (one finding
 *   per file). `unless` suppresses a rule when a compensating marker is present.
 *
 * The factory is the single `analyze` implementation, so a new config adapter
 * cannot drift from the evidence contract or silently skip its conformance
 * corpus.
 */

import type { AuditFinding, FindingSeverity } from "../finding"
import { allLineMatches, infraFinding, maskHashComments } from "./checks"
import type { InfraAdapter, InfraCategory, InfraConformanceCorpus, InfraFile } from "./types"

interface ConfigRule {
  /** Stable rule id, e.g. `devops/terraform/public-resource`. */
  id: string
  /** A line that proves the defect. Repeatable. */
  match?: RegExp
  /** A marker whose absence proves the defect. Checked once per file. */
  require?: RegExp
  /** Suppress the rule when this marker is present. */
  unless?: RegExp
  message: string
  /** Extra evidence lines appended after the observation. */
  evidence?: readonly string[]
  severity?: FindingSeverity
  /** Restrict the rule to some files of the adapter's set. */
  applyTo?: (file: InfraFile) => boolean
}

interface ConfigAdapterSpec {
  id: string
  title: string
  category: InfraCategory
  tools: readonly string[]
  matches: (file: InfraFile) => boolean
  rules: readonly ConfigRule[]
  conformance: InfraConformanceCorpus
}

/**
 * Analyze one file set against a rule table.
 *
 * Top-level (not a method) so the call graph proves the helper calls reachable;
 * `createConfigAdapter` closes over `spec` and delegates here.
 */
function analyzeConfigFiles(spec: ConfigAdapterSpec, files: readonly InfraFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files.filter(spec.matches)) {
    for (const rule of spec.rules) {
      if (rule.applyTo && !rule.applyTo(file)) continue
      const masked = maskHashComments(file.source)
      if (rule.unless?.test(masked)) continue
      if (rule.match) {
        for (const hit of allLineMatches(masked, rule.match)) {
          findings.push(
            infraFinding({
              ruleId: rule.id,
              path: file.path,
              line: hit.line,
              message: rule.message,
              evidence: [...(rule.evidence ?? []), `line: ${hit.match[0].trim().slice(0, 160)}`],
              symbol: `${rule.id}:${hit.line}`,
              ...(rule.severity ? { severity: rule.severity } : {}),
            }),
          )
        }
      }
      if (rule.require && !rule.require.test(masked)) {
        findings.push(
          infraFinding({
            ruleId: rule.id,
            path: file.path,
            line: 1,
            message: rule.message,
            evidence: [...(rule.evidence ?? []), `required marker absent: ${rule.require.source.slice(0, 120)}`],
            symbol: `${rule.id}:missing`,
            ...(rule.severity ? { severity: rule.severity } : {}),
          }),
        )
      }
    }
  }
  return findings
}

/** Build a conformance-gated config adapter from a rule table. */
export function createConfigAdapter(spec: ConfigAdapterSpec): InfraAdapter {
  for (const rule of spec.rules) {
    if (rule.match && rule.require) {
      throw new Error(`devops config rule ${rule.id} declares both match and require; use unless as the gate`)
    }
  }
  return {
    id: spec.id,
    title: spec.title,
    category: spec.category,
    tools: spec.tools,
    matches: spec.matches,
    analyze: (files) => analyzeConfigFiles(spec, files),
    conformance: spec.conformance,
  }
}
