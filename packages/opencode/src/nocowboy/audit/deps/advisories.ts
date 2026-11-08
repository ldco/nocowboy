/**
 * Offline advisory snapshot and matching.
 *
 * The default audit is offline and deterministic: it matches resolved lockfile
 * versions against a versioned snapshot bundled with the harness. An online
 * lookup is an explicit opt-in (`DepsAuditOptions.online.enabled`) and is never
 * reached by tests or by a default run.
 *
 * The snapshot is data, not code paths: a malformed snapshot from an external
 * source fails validation instead of weakening the audit.
 */

import semver from "semver"
import { isDependencyEcosystem, type Dependency, type DependencyEcosystem, type UncheckedDependencyInput } from "./types"

export const ADVISORY_SCHEMA_VERSION = 1

export const ADVISORY_SEVERITIES = ["low", "moderate", "high", "critical"] as const
export type AdvisorySeverity = (typeof ADVISORY_SEVERITIES)[number]

export interface Advisory {
  /** Primary identifier, a CVE for a CVE-backed advisory. */
  id: string
  /** Alternative identifiers (GHSA, CVE twin). */
  aliases?: string[]
  package: string
  ecosystem: DependencyEcosystem
  /** semver range of affected resolved versions. */
  affected: string
  severity: AdvisorySeverity
  summary: string
  /** First fixed version, when a fixed release exists. */
  fixed?: string
  url?: string
}

export interface AdvisorySnapshot {
  schemaVersion: number
  /** Versioned snapshot label, e.g. `2026.01.1`. */
  version: string
  /** Snapshot generation date (`YYYY-MM-DD`); never the wall clock. */
  generated: string
  source: "bundled" | "online" | "custom"
  advisories: Advisory[]
}

export class AdvisorySnapshotError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AdvisorySnapshotError"
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function advisory(value: unknown, index: number): Advisory {
  const entry = object(value)
  if (!entry) throw new AdvisorySnapshotError(`advisories[${index}] must be an object`)
  const id = nonEmpty(entry.id)
  const pkg = nonEmpty(entry.package)
  const ecosystem = nonEmpty(entry.ecosystem)
  const affected = nonEmpty(entry.affected)
  const severity = nonEmpty(entry.severity)
  const summary = nonEmpty(entry.summary)
  if (!id) throw new AdvisorySnapshotError(`advisories[${index}].id is required`)
  if (!pkg) throw new AdvisorySnapshotError(`advisories[${index}].package is required`)
  if (!ecosystem || !isDependencyEcosystem(ecosystem)) {
    throw new AdvisorySnapshotError(`advisories[${index}].ecosystem is not a known ecosystem`)
  }
  if (!affected) throw new AdvisorySnapshotError(`advisories[${index}].affected is required`)
  if (!severity || !(ADVISORY_SEVERITIES as readonly string[]).includes(severity)) {
    throw new AdvisorySnapshotError(`advisories[${index}].severity is invalid`)
  }
  if (!summary) throw new AdvisorySnapshotError(`advisories[${index}].summary is required`)
  const aliases = Array.isArray(entry.aliases)
    ? entry.aliases.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : undefined
  const fixed = nonEmpty(entry.fixed)
  const url = nonEmpty(entry.url)
  return {
    id,
    package: pkg,
    ecosystem,
    affected,
    severity: severity as AdvisorySeverity,
    summary,
    ...(aliases && aliases.length > 0 ? { aliases } : {}),
    ...(fixed ? { fixed } : {}),
    ...(url ? { url } : {}),
  }
}

/** Parse a snapshot from JSON text. Trust-boundary validation for external input. */
export function parseAdvisorySnapshot(text: string): AdvisorySnapshot {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    throw new AdvisorySnapshotError(
      `invalid advisory snapshot JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const root = object(data)
  if (!root) throw new AdvisorySnapshotError("advisory snapshot must be an object")
  if (root.schemaVersion !== ADVISORY_SCHEMA_VERSION) {
    throw new AdvisorySnapshotError(
      `advisory snapshot schemaVersion must be ${ADVISORY_SCHEMA_VERSION}, got ${String(root.schemaVersion)}`,
    )
  }
  const version = nonEmpty(root.version)
  const generated = nonEmpty(root.generated)
  const source = nonEmpty(root.source) ?? "custom"
  if (!version) throw new AdvisorySnapshotError("advisory snapshot version is required")
  if (!generated || !/^\d{4}-\d{2}-\d{2}$/.test(generated)) {
    throw new AdvisorySnapshotError("advisory snapshot generated must be an ISO date (YYYY-MM-DD)")
  }
  if (source !== "bundled" && source !== "online" && source !== "custom") {
    throw new AdvisorySnapshotError(`advisory snapshot source is invalid: ${source}`)
  }
  if (!Array.isArray(root.advisories)) throw new AdvisorySnapshotError("advisory snapshot advisories must be an array")
  return {
    schemaVersion: ADVISORY_SCHEMA_VERSION,
    version,
    generated,
    source,
    advisories: root.advisories.map(advisory),
  }
}

/**
 * The bundled snapshot. It is deliberately small and versioned: the audit is
 * reproducible offline and a snapshot refresh is a reviewable data change.
 */
export const OFFLINE_ADVISORY_SNAPSHOT: AdvisorySnapshot = {
  schemaVersion: ADVISORY_SCHEMA_VERSION,
  version: "2026.01.1",
  generated: "2026-01-15",
  source: "bundled",
  advisories: [
    {
      id: "CVE-2021-23337",
      package: "lodash",
      ecosystem: "npm",
      affected: "<4.17.21",
      severity: "high",
      summary: "command injection in lodash template",
      fixed: "4.17.21",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2021-23337",
    },
    {
      id: "CVE-2021-44906",
      package: "minimist",
      ecosystem: "npm",
      affected: "<1.2.6",
      severity: "critical",
      summary: "prototype pollution in minimist",
      fixed: "1.2.6",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2021-44906",
    },
    {
      id: "CVE-2022-0235",
      package: "node-fetch",
      ecosystem: "npm",
      affected: "<2.6.7",
      severity: "high",
      summary: "exposure of sensitive information in node-fetch",
      fixed: "2.6.7",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2022-0235",
    },
    {
      id: "CVE-2018-18074",
      package: "requests",
      ecosystem: "pip",
      affected: "<2.20.0",
      severity: "high",
      summary: "credentials leak on redirect in requests",
      fixed: "2.20.0",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2018-18074",
    },
    {
      id: "CVE-2019-11324",
      package: "urllib3",
      ecosystem: "pip",
      affected: "<1.24.2",
      severity: "high",
      summary: "certificate verification bypass in urllib3",
      fixed: "1.24.2",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2019-11324",
    },
    {
      id: "CVE-2021-38561",
      package: "golang.org/x/text",
      ecosystem: "go",
      affected: "<0.3.8",
      severity: "high",
      summary: "out-of-bounds read in golang.org/x/text",
      fixed: "0.3.8",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2021-38561",
    },
    {
      id: "CVE-2020-26235",
      package: "time",
      ecosystem: "cargo",
      affected: "<0.2.23",
      severity: "high",
      summary: "segfault on environment variable read in time",
      fixed: "0.2.23",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2020-26235",
    },
    {
      id: "CVE-2019-5418",
      package: "rails",
      ecosystem: "gem",
      affected: "<5.2.2.1",
      severity: "high",
      summary: "file content disclosure in Rails render",
      fixed: "5.2.2.1",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2019-5418",
    },
    {
      id: "CVE-2024-21907",
      package: "Newtonsoft.Json",
      ecosystem: "nuget",
      affected: "<13.0.1",
      severity: "high",
      summary: "improper handling of exceptional conditions in Newtonsoft.Json",
      fixed: "13.0.1",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2024-21907",
    },
    {
      id: "CVE-2021-44228",
      package: "org.apache.logging.log4j:log4j-core",
      ecosystem: "maven",
      affected: "<2.15.0",
      severity: "critical",
      summary: "remote code execution in Log4Shell",
      fixed: "2.15.0",
      url: "https://nvd.nist.gov/vuln/detail/CVE-2021-44228",
    },
  ],
}

/** Strip a leading `v` from Go/Cargo-style versions before semver comparison. */
export function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, "")
}

export type VersionMatch = "match" | "no-match" | "unknown"

/** Does a resolved version fall inside an advisory range? */
export function advisoryAffects(version: string, affected: string): VersionMatch {
  const normalized = normalizeVersion(version)
  if (!semver.valid(normalized) || !semver.validRange(affected)) return "unknown"
  try {
    return semver.satisfies(normalized, affected) ? "match" : "no-match"
  } catch {
    return "unknown"
  }
}

export interface AdvisoryMatch {
  dependency: Dependency
  advisory: Advisory
}

export interface AdvisoryResult {
  matches: AdvisoryMatch[]
  unchecked: UncheckedDependencyInput[]
}

/**
 * Match resolved dependencies against a snapshot. Manifest ranges are not
 * matched: a range is not an installed version. An unparsable resolved version
 * is reported as unchecked rather than guessed.
 */
export function checkAdvisories(
  dependencies: readonly Dependency[],
  snapshot: AdvisorySnapshot = OFFLINE_ADVISORY_SNAPSHOT,
): AdvisoryResult {
  const matches: AdvisoryMatch[] = []
  const unchecked: UncheckedDependencyInput[] = []
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    if (dependency.kind === "manifest") {
      if (!semver.valid(normalizeVersion(dependency.version))) {
        const key = `${dependency.path}\u0000${dependency.ecosystem}\u0000${dependency.name}`
        if (!seen.has(key)) {
          seen.add(key)
          unchecked.push({
            path: dependency.path,
            format: `${dependency.ecosystem}-manifest`,
            reason: "unresolved-manifest-range",
            detail: `${dependency.name}@${dependency.version}`,
          })
        }
      }
      continue
    }
    for (const advisory of snapshot.advisories) {
      if (advisory.ecosystem !== dependency.ecosystem) continue
      if (advisory.package.toLowerCase() !== dependency.name.toLowerCase()) continue
      const result = advisoryAffects(dependency.version, advisory.affected)
      if (result === "unknown") {
        const key = `${dependency.path}\u0000${dependency.name}\u0000${dependency.version}`
        if (!seen.has(key)) {
          seen.add(key)
          unchecked.push({
            path: dependency.path,
            format: `${dependency.ecosystem}-version`,
            reason: "unparsable-version",
            detail: `${dependency.name}@${dependency.version}`,
          })
        }
        continue
      }
      if (result === "match") matches.push({ dependency, advisory })
    }
  }
  return { matches, unchecked }
}
