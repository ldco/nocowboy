/**
 * Peer-dependency conflicts.
 *
 * A peer range is a contract between the declaring package and the runtime the
 * consumer installs. The check compares each declared range with every resolved
 * version of that peer in the same audit. A peer with no resolved version is not
 * a conflict — npm may install it or mark it optional; that is a different
 * finding and would be a guess here.
 */

import semver from "semver"
import type { AuditFinding } from "../finding"
import { DEPS_RULE_IDS, dependencyFinding } from "./findings"
import { normalizeVersion } from "./advisories"
import type { Dependency, PeerRequirement } from "./types"

export function checkPeerConflicts(
  peers: readonly PeerRequirement[],
  dependencies: readonly Dependency[],
): AuditFinding[] {
  const installed = new Map<string, string[]>()
  for (const dependency of dependencies) {
    if (dependency.kind !== "lockfile") continue
    const key = dependency.name.toLowerCase()
    const list = installed.get(key)
    if (list) list.push(dependency.version)
    else installed.set(key, [dependency.version])
  }
  const findings: AuditFinding[] = []
  const seen = new Set<string>()
  for (const peer of peers) {
    const versions = installed.get(peer.name.toLowerCase())
    if (!versions || versions.length === 0) continue
    const range = peer.range
    if (!semver.validRange(range)) continue
    const satisfies = versions.some((version) => {
      const normalized = normalizeVersion(version)
      return semver.valid(normalized) && semver.satisfies(normalized, range)
    })
    if (satisfies) continue
    const key = `${peer.peerOf}\u0000${peer.name}\u0000${range}`
    if (seen.has(key)) continue
    seen.add(key)
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.peerConflict,
        severity: "error",
        path: peer.path,
        line: peer.line,
        symbol: `${peer.peerOf}>${peer.name}`,
        message: `peer conflict: ${peer.peerOf} requires ${peer.name}@${range}, installed ${[...new Set(versions)].sort().join(", ")}`,
        evidence: [
          `peer: ${peer.peerOf} -> ${peer.name}@${range}`,
          `installed: ${[...new Set(versions)].sort().join(", ")}`,
        ],
      }),
    )
  }
  return findings
}
