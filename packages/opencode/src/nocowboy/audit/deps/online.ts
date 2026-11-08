/**
 * Optional online advisory lookup (OSV).
 *
 * Off by default and never exercised by tests: the caller must pass
 * `online: { enabled: true }`. The function is injectable (`fetch`) so a host
 * can route it through a proxy and a test can prove the default path makes no
 * request. A failed lookup is a coverage hole, never a crash: the orchestrator
 * records it as unchecked and keeps the offline snapshot.
 */

import { ADVISORY_SCHEMA_VERSION, ADVISORY_SEVERITIES, type Advisory, type AdvisorySeverity, type AdvisorySnapshot } from "./advisories"
import type { Dependency, DependencyEcosystem } from "./types"

export const OSV_QUERYBATCH_URL = "https://api.osv.dev/v1/querybatch"

export interface OnlineAdvisoryOptions {
  /** `globalThis.fetch` by default. */
  fetch?: typeof fetch
  url?: string
  /** Dependencies per request; OSV accepts a batch. */
  batchSize?: number
  signal?: AbortSignal
}

export class OnlineAdvisoryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "OnlineAdvisoryError"
  }
}

const ECOSYSTEM: Record<DependencyEcosystem, string> = {
  npm: "npm",
  pip: "PyPI",
  go: "Go",
  cargo: "crates.io",
  composer: "Packagist",
  gem: "RubyGems",
  nuget: "NuGet",
  maven: "Maven",
  gradle: "Maven",
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function severityOf(value: unknown): AdvisorySeverity {
  if (typeof value !== "string") return "moderate"
  const lower = value.toLowerCase()
  if (lower === "low" || lower === "moderate" || lower === "high" || lower === "critical") return lower
  if (lower === "medium") return "moderate"
  if ((ADVISORY_SEVERITIES as readonly string[]).includes(lower)) return lower as AdvisorySeverity
  return "moderate"
}

function parseBatch(data: unknown): unknown[][] {
  const root = object(data)
  const results = root?.results
  if (!Array.isArray(results)) throw new OnlineAdvisoryError('OSV response has no "results" array')
  return results.map((entry, index) => {
    const result = object(entry)
    if (!result) throw new OnlineAdvisoryError(`OSV results[${index}] is not an object`)
    const vulns = result.vulns
    if (vulns === undefined) return []
    if (!Array.isArray(vulns)) throw new OnlineAdvisoryError(`OSV results[${index}].vulns is not an array`)
    return vulns
  })
}

function advisoryFromVuln(vuln: unknown, dependency: Dependency, index: number): Advisory {
  const entry = object(vuln)
  if (!entry) throw new OnlineAdvisoryError(`OSV vuln ${index} is not an object`)
  const vulnId = typeof entry.id === "string" ? entry.id : ""
  if (vulnId === "") throw new OnlineAdvisoryError(`OSV vuln ${index} has no id`)
  const aliases = strings(entry.aliases)
  const cve = [vulnId, ...aliases].find((id) => /^CVE-\d{4}-\d+$/i.test(id))
  const summary = typeof entry.summary === "string" && entry.summary.trim() !== "" ? entry.summary : vulnId
  const database = object(entry.database_specific)
  const severity = severityOf(database?.severity)
  const url = `https://osv.dev/vulnerability/${encodeURIComponent(vulnId)}`
  return {
    id: cve ?? vulnId,
    aliases: [vulnId, ...aliases.filter((alias) => alias !== cve && alias !== vulnId)],
    package: dependency.name,
    ecosystem: dependency.ecosystem,
    affected: `=${dependency.version}`,
    severity,
    summary,
    url,
  }
}

/**
 * Query OSV for the resolved dependencies and return a snapshot. The returned
 * advisories are version-exact: OSV's batch query already filtered by version,
 * so `affected` is `=<version>` and the matcher re-applies the same fact.
 */
export async function fetchOnlineAdvisories(
  dependencies: readonly Dependency[],
  options: OnlineAdvisoryOptions = {},
): Promise<AdvisorySnapshot> {
  const target = dependencies.filter((dependency) => dependency.kind === "lockfile")
  const batchSize = Math.max(1, options.batchSize ?? 100)
  const request = options.fetch ?? globalThis.fetch
  if (typeof request !== "function") throw new OnlineAdvisoryError("no fetch implementation available")
  const url = options.url ?? OSV_QUERYBATCH_URL
  const advisories: Advisory[] = []
  for (let start = 0; start < target.length; start += batchSize) {
    const batch = target.slice(start, start + batchSize)
    const queries = batch.map((dependency) => ({
      package: { name: dependency.name, ecosystem: ECOSYSTEM[dependency.ecosystem] },
      version: dependency.version.replace(/^v/i, ""),
    }))
    const response = await request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queries }),
      ...(options.signal ? { signal: options.signal } : {}),
    })
    if (!response.ok) throw new OnlineAdvisoryError(`OSV request failed: HTTP ${response.status}`)
    const data: unknown = await response.json()
    const batches = parseBatch(data)
    if (batches.length !== queries.length) {
      throw new OnlineAdvisoryError(`OSV returned ${batches.length} result(s) for ${queries.length} quer${queries.length === 1 ? "y" : "ies"}`)
    }
    for (let index = 0; index < batches.length; index++) {
      const dependency = batch[index]
      if (!dependency) continue
      const vulns = batches[index]
      for (let vulnIndex = 0; vulnIndex < vulns.length; vulnIndex++) {
        const vuln = vulns[vulnIndex]
        advisories.push(advisoryFromVuln(vuln, dependency, vulnIndex))
      }
    }
  }
  const seen = new Set<string>()
  const unique = advisories.filter((advisory) => {
    const key = `${advisory.id}\u0000${advisory.package}\u0000${advisory.affected}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const generated = new Date().toISOString().slice(0, 10)
  return {
    schemaVersion: ADVISORY_SCHEMA_VERSION,
    version: `osv-${generated}`,
    generated,
    source: "online",
    advisories: unique,
  }
}
