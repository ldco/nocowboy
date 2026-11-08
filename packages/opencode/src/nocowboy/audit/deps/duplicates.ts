/**
 * Duplicate dependencies: one package resolved to several versions.
 *
 * A duplicate is a supply-chain and correctness concern (two copies of a
 * singleton, two advisory surfaces), but it is not automatically wrong: the
 * finding names every version so a human can decide whether to dedupe.
 */

import type { AuditFinding } from "../finding"
import { DEPS_RULE_IDS, dependencyFinding } from "./findings"
import type { Dependency } from "./types"

export function checkDuplicates(dependencies: readonly Dependency[]): AuditFinding[] {
  const groups = new Map<string, Dependency[]>()
  for (const dependency of dependencies) {
    if (dependency.kind !== "lockfile") continue
    const key = `${dependency.ecosystem}\u0000${dependency.name.toLowerCase()}`
    const list = groups.get(key)
    if (list) list.push(dependency)
    else groups.set(key, [dependency])
  }
  const findings: AuditFinding[] = []
  for (const list of groups.values()) {
    const versions = [...new Set(list.map((dependency) => dependency.version))].sort()
    if (versions.length < 2) continue
    const first = list[0]
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.duplicate,
        severity: "warning",
        path: first.path,
        line: first.line,
        symbol: first.name,
        message: `${first.ecosystem} dependency ${first.name} resolves to ${versions.length} versions: ${versions.join(", ")}`,
        evidence: [
          `package: ${first.ecosystem}/${first.name}`,
          `versions: ${versions.join(", ")}`,
          `paths: ${[...new Set(list.map((dependency) => dependency.path))].sort().join(", ")}`,
        ],
      }),
    )
  }
  return findings
}
