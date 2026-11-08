/**
 * License policy for dependency findings.
 *
 * A policy names licenses that are forbidden for the product and licenses that
 * are incompatible with its distribution. Both lists are data; the default is
 * a conservative strong-copyleft policy. An unknown or absent license is not a
 * finding here — inventing a verdict from missing data would be a false
 * positive.
 */

import type { AuditFinding } from "../finding"
import { DEPS_RULE_IDS, dependencyFinding, packageEvidence } from "./findings"
import type { Dependency } from "./types"

export interface LicensePolicy {
  /** Licenses that may never ship in this product. */
  forbidden: readonly string[]
  /** Licenses that conflict with the project's own distribution model. */
  incompatible: readonly string[]
}

export const DEFAULT_LICENSE_POLICY: LicensePolicy = {
  forbidden: ["AGPL-3.0", "GPL-3.0", "SSPL-1.0", "BUSL-1.1", "CPAL-1.0", "EUPL-1.1"],
  incompatible: ["GPL-2.0", "LGPL-3.0", "LGPL-2.1", "EUPL-1.2"],
}

/** Normalize an SPDX id: uppercase, strip `-only`/`-or-later` and a trailing `+`. */
export function normalizeLicense(id: string): string {
  return id
    .trim()
    .toUpperCase()
    .replace(/\+$/, "")
    .replace(/-ONLY$/, "")
    .replace(/-OR-LATER$/, "")
}

/** Split an SPDX expression into its license ids, ignoring operators/parens. */
export function licenseIds(expression: string): string[] {
  return expression
    .replace(/[()]/g, " ")
    .split(/\s+(?:OR|AND|WITH)\s+/i)
    .map((part) => part.trim())
    .filter((part) => part !== "")
}

function forbiddenMatches(id: string, policy: readonly string[]): boolean {
  const normalized = normalizeLicense(id)
  return policy.some((entry) => normalizeLicense(entry) === normalized)
}

export interface LicenseResult {
  findings: AuditFinding[]
}

export function checkLicenses(
  dependencies: readonly Dependency[],
  policy: LicensePolicy = DEFAULT_LICENSE_POLICY,
): LicenseResult {
  const findings: AuditFinding[] = []
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    if (!dependency.license) continue
    const ids = licenseIds(dependency.license)
    const forbidden = ids.filter((id) => forbiddenMatches(id, policy.forbidden))
    const incompatible = ids.filter((id) => forbiddenMatches(id, policy.incompatible))
    if (forbidden.length === 0 && incompatible.length === 0) continue
    const key = `${dependency.ecosystem}\u0000${dependency.name}\u0000${dependency.version}`
    if (seen.has(key)) continue
    seen.add(key)
    const severity = forbidden.length > 0 ? "error" : "warning"
    const kind = forbidden.length > 0 ? "forbidden" : "incompatible"
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.license,
        severity,
        path: dependency.path,
        line: dependency.line,
        symbol: dependency.name,
        message: `${dependency.ecosystem} dependency ${dependency.name}@${dependency.version} has a ${kind} license: ${dependency.license}`,
        evidence: [packageEvidence(dependency), `license: ${dependency.license}`, `policy: ${kind}`],
      }),
    )
  }
  return { findings }
}

/** The policy entries that were actually applied, for the report header. */
export function describeLicensePolicy(policy: LicensePolicy = DEFAULT_LICENSE_POLICY): string {
  return `forbidden ${policy.forbidden.join(", ") || "none"}; incompatible ${policy.incompatible.join(", ") || "none"}`
}
