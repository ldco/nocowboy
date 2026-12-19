/**
 * Requirement → subsystem/file mapping.
 *
 * The audit never asks a model where a requirement lives. It reads the anchors
 * the requirement already carries: backticked paths, module names and the
 * ProjectProfile's package roots. A requirement that names a path the audit
 * scope does not contain is `unchecked` — the honest outcome, because the
 * requirement cannot be checked where it was supposed to apply.
 *
 * A requirement with no code anchor is *global*: principles and prose rules
 * apply to every module, so they are mapped to the whole project instead of
 * being reported as a gap. The distinction is explicit, not inferred at render
 * time.
 */

import type {
  Requirement,
  RequirementCoverageEntry,
  RequirementMappingInput,
  RequirementsCoverage,
} from "./types"
import { anchorRequirement, moduleFor, toPosix } from "./map-anchor"

export { moduleFor }

interface MapRequirementsOptions {
  /** Paths in the audit scope; when omitted the whole mapped project is the scope. */
  scope?: readonly string[]
  /** Keep dangling requirements as unchecked (full audit); drop them in a diff scope. */
  includeDangling?: boolean
}

interface MappedRequirements {
  requirements: Requirement[]
  coverage: RequirementsCoverage
}

function stripToken(raw: string): string {
  const withoutLine = raw.replace(/:\d+(?:-\d+)?$/, "")
  return toPosix(withoutLine.replace(/[),.;'"]+$/g, ""))
}

/** Looks like a repository path rather than a symbol or a sentence. */
function looksLikePath(token: string): boolean {
  if (token.startsWith("-")) return false
  if (/\s/.test(token)) return false
  if (token.includes("/")) return true
  return /^[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|php|java|kt|cs|swift|dart|ex|exs|svelte|vue|astro|json|md|ya?ml|toml|sql|sh|conf|tf)$/i.test(
    token,
  )
}

/** Backticked tokens and bare path-like words; order preserved, duplicates dropped. */
export function requirementTokens(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    const raw = match[1]?.trim()
    if (raw) {
      const token = stripToken(raw)
      if (token && !seen.has(token)) {
        seen.add(token)
        out.push(token)
      }
    }
  }
  for (const raw of text.split(/[\s,;()]+/)) {
    const token = stripToken(raw)
    if (!token || !looksLikePath(token) || seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

/** Map every requirement, then filter the result to the audit scope. */
export function mapRequirements(
  requirements: readonly Requirement[],
  mapping: RequirementMappingInput,
  options: MapRequirementsOptions = {},
): MappedRequirements {
  const pathSet = new Set(mapping.paths.map(toPosix))
  const scope = options.scope ? new Set(options.scope.map(toPosix)) : undefined
  const scopeModules = scope ? new Set([...scope].map((path) => moduleFor(path, mapping.modules)).filter(Boolean)) : undefined
  const includeDangling = options.includeDangling !== false

  const mapped: Requirement[] = []
  const entries: RequirementCoverageEntry[] = []
  const bySubsystem = new Map<string, Set<string>>()

  for (const requirement of requirements) {
    const anchor = anchorRequirement(requirement, requirementTokens(requirement.text), mapping, pathSet)
    const global = anchor.files.length === 0 && anchor.subsystems.length === 0 && anchor.dangling.length === 0
    const scopedFiles = scope ? anchor.files.filter((file) => scope.has(file)) : anchor.files
    const scopedSubsystems = scopeModules
      ? anchor.subsystems.filter((name) => scopeModules.has(name))
      : anchor.subsystems

    // Scope filter: a requirement outside a diff scope is not a gap, it is out
    // of the audited zone. A global rule stays applicable everywhere.
    if (scope && !global && scopedFiles.length === 0 && scopedSubsystems.length === 0) {
      if (!(includeDangling && anchor.dangling.length > 0)) continue
    }
    if (!includeDangling && anchor.dangling.length > 0 && anchor.files.length === 0 && anchor.subsystems.length === 0) {
      continue
    }

    const resolved: Requirement = {
      ...requirement,
      files: scopedFiles,
      subsystems: global ? mapping.modules.map((module) => module.name).sort() : scopedSubsystems,
      ...(global ? { global: true } : {}),
    }
    mapped.push(resolved)

    const dangling = anchor.dangling.length > 0 && anchor.files.length === 0 && anchor.subsystems.length === 0
    const audited = mapping.audited ? new Set(mapping.audited.map(toPosix)) : undefined
    const status = entryStatus(resolved, dangling, audited)
    entries.push({
      id: resolved.id,
      title: resolved.title,
      source: resolved.source,
      subsystems: resolved.subsystems,
      files: resolved.files,
      status,
      reason: entryReason(anchor, dangling, status),
    })
    if (status !== "unchecked") {
      for (const subsystem of resolved.subsystems) {
        const ids = bySubsystem.get(subsystem) ?? new Set<string>()
        ids.add(resolved.id)
        bySubsystem.set(subsystem, ids)
      }
    }
  }

  const sortedSubsystems: Record<string, string[]> = {}
  for (const [name, ids] of [...bySubsystem.entries()].sort((left, right) => left[0].localeCompare(right[0]))) {
    sortedSubsystems[name] = [...ids].sort()
  }
  entries.sort((left, right) => left.id.localeCompare(right.id))
  return {
    requirements: mapped.sort((left, right) => left.id.localeCompare(right.id)),
    coverage: {
      total: entries.length,
      mapped: entries.filter((entry) => entry.status === "mapped").length,
      scan: entries.filter((entry) => entry.status === "scan").length,
      unchecked: entries.filter((entry) => entry.status === "unchecked").length,
      entries,
      bySubsystem: sortedSubsystems,
    },
  }
}

function entryStatus(
  resolved: Requirement,
  dangling: boolean,
  audited: ReadonlySet<string> | undefined,
): RequirementCoverageEntry["status"] {
  if (dangling) return "unchecked"
  if (audited && resolved.files.length > 0 && !resolved.files.some((file) => audited.has(file))) return "scan"
  return "mapped"
}

function entryReason(
  anchor: ReturnType<typeof anchorRequirement>,
  dangling: boolean,
  status: RequirementCoverageEntry["status"],
): string {
  if (dangling) return `the requirement names ${anchor.dangling.join(", ")}, which the audit scope does not contain`
  if (status === "scan") return "the requirement maps only to docs/config files, which the deterministic scan covers"
  return ""
}

/** Whether a requirement applies to a concrete audit zone. */
export function requirementAppliesTo(
  requirement: Requirement,
  zone: readonly string[],
  modules: RequirementMappingInput["modules"],
): boolean {
  if (requirement.global) return true
  if (requirement.files.some((file) => zone.includes(file))) return true
  if (requirement.subsystems.length === 0) return false
  const owners = new Set(zone.map((file) => moduleFor(file, modules)).filter((name): name is string => !!name))
  return requirement.subsystems.some((subsystem) => owners.has(subsystem))
}
