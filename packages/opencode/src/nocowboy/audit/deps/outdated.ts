/**
 * Outdated dependencies against a bundled latest-version snapshot.
 *
 * Offline by contract: "latest" is a reviewable, versioned map, not a network
 * call. A package absent from the snapshot is not judged. Only resolved
 * lockfile versions are compared; a manifest range says nothing about what is
 * installed.
 */

import semver from "semver"
import type { AuditFinding } from "../finding"
import { DEPS_RULE_IDS, dependencyFinding, packageEvidence } from "./findings"
import { normalizeVersion } from "./advisories"
import type { Dependency, DependencyEcosystem } from "./types"

/** Versioned latest-version snapshot used by the offline audit. */
export const LATEST_VERSIONS_SNAPSHOT = {
  version: "2026.01.1",
  generated: "2026-01-15",
  latest: {
    npm: {
      lodash: "4.17.21",
      minimist: "1.2.8",
      "node-fetch": "3.3.2",
      react: "19.0.0",
      express: "4.21.2",
      axios: "1.7.9",
      typescript: "5.7.2",
    },
    pip: {
      requests: "2.32.3",
      urllib3: "2.3.0",
      numpy: "2.2.1",
      flask: "3.1.0",
    },
    go: {
      "golang.org/x/text": "0.21.0",
    },
    cargo: {
      time: "0.3.37",
      serde: "1.0.217",
    },
    gem: {
      rails: "8.0.1",
    },
    nuget: {
      "Newtonsoft.Json": "13.0.3",
    },
    maven: {
      "org.apache.logging.log4j:log4j-core": "2.24.3",
    },
    composer: {},
    gradle: {},
  },
} as const satisfies {
  version: string
  generated: string
  latest: Record<DependencyEcosystem, Record<string, string>>
}

export interface LatestVersions {
  version: string
  generated: string
  latest: Partial<Record<DependencyEcosystem, Record<string, string>>>
}

export type OutdatedLevel = "major" | "minor" | "patch"

export interface OutdatedEntry {
  dependency: Dependency
  latest: string
  level: OutdatedLevel
}

export interface OutdatedResult {
  entries: OutdatedEntry[]
  findings: AuditFinding[]
}

function lookup(latest: LatestVersions, ecosystem: DependencyEcosystem, name: string): string | undefined {
  const table = latest.latest[ecosystem]
  if (!table) return undefined
  if (table[name]) return table[name]
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(table)) if (key.toLowerCase() === lower) return value
  return undefined
}

export function checkOutdated(
  dependencies: readonly Dependency[],
  latest: LatestVersions = LATEST_VERSIONS_SNAPSHOT,
): OutdatedResult {
  const entries: OutdatedEntry[] = []
  const findings: AuditFinding[] = []
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    if (dependency.kind !== "lockfile") continue
    const target = lookup(latest, dependency.ecosystem, dependency.name)
    if (!target) continue
    const current = normalizeVersion(dependency.version)
    if (!semver.valid(current) || !semver.valid(target)) continue
    if (!semver.lt(current, target)) continue
    const diff = semver.diff(current, target)
    const level: OutdatedLevel = diff === "major" || diff === "premajor" ? "major" : diff === "minor" || diff === "preminor" ? "minor" : "patch"
    const key = `${dependency.ecosystem}\u0000${dependency.name}\u0000${dependency.version}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ dependency, latest: target, level })
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.outdated,
        severity: level === "major" ? "warning" : "info",
        path: dependency.path,
        line: dependency.line,
        symbol: dependency.name,
        message: `${dependency.ecosystem} dependency ${dependency.name}@${dependency.version} is behind ${target} (${level})`,
        evidence: [packageEvidence(dependency), `latest: ${target}`, `outdated: ${level}`],
      }),
    )
  }
  return { entries, findings }
}
