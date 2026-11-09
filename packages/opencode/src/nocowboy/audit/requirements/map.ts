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

const MAX_FILES_PER_REQUIREMENT = 40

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

function toPosix(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function normalizeModuleName(value: string): string {
  return value.trim().toLowerCase()
}

/** The most specific module containing `path`; the empty root owns the rest. */
export function moduleFor(path: string, modules: RequirementMappingInput["modules"]): string | undefined {
  const normalized = toPosix(path)
  let best: RequirementMappingInput["modules"][number] | undefined
  for (const module of modules) {
    if (module.root === "") {
      if (!best) best = module
      continue
    }
    if (normalized.startsWith(`${module.root}/`) || normalized === module.root) {
      if (!best || module.root.length > best.root.length) best = module
    }
  }
  return best?.name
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

interface Anchor {
  files: string[]
  subsystems: string[]
  dangling: string[]
}

function anchorRequirement(
  requirement: Requirement,
  mapping: RequirementMappingInput,
  pathSet: ReadonlySet<string>,
): Anchor {
  const files = new Set<string>()
  const subsystems = new Set<string>()
  const dangling = new Set<string>()

  const moduleByName = new Map(mapping.modules.map((module) => [normalizeModuleName(module.name), module]))
  // Refs name where the requirement is stated (`AGENTS.md`), not what it applies
  // to. Treating them as code anchors made every prose rule dangling.
  const tokens = requirementTokens(requirement.text)

  for (const token of tokens) {
    const module = moduleByName.get(normalizeModuleName(token))
    if (module) {
      subsystems.add(module.name)
      continue
    }
    if (pathSet.has(token)) {
      files.add(token)
      const owner = moduleFor(token, mapping.modules)
      if (owner) subsystems.add(owner)
      continue
    }
    const prefix = token.endsWith("/") ? token : `${token}/`
    const under = mapping.paths.filter((path) => path.startsWith(prefix))
    if (under.length > 0) {
      for (const path of under.slice(0, MAX_FILES_PER_REQUIREMENT)) files.add(path)
      for (const path of under) {
        const owner = moduleFor(path, mapping.modules)
        if (owner) subsystems.add(owner)
      }
      continue
    }
    if (token.includes("/") || /\.(?:ts|tsx|js|jsx|py|go|rs|md|json|ya?ml|toml|sql|sh|tf)$/i.test(token)) {
      dangling.add(token)
    }
  }

  // A module named in prose still anchors the requirement.
  const lower = requirement.text.toLowerCase()
  for (const module of mapping.modules) {
    if (module.name.length < 4) continue
    if (!lower.includes(module.name.toLowerCase())) continue
    if (new RegExp(`(^|[^a-z0-9_-])${escapeRegExp(module.name.toLowerCase())}([^a-z0-9_-]|$)`).test(lower)) {
      subsystems.add(module.name)
    }
  }

  for (const file of requirement.files) {
    const normalized = toPosix(file)
    if (pathSet.has(normalized)) files.add(normalized)
  }

  return { files: [...files].sort(), subsystems: [...subsystems].sort(), dangling: [...dangling].sort() }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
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
    const anchor = anchorRequirement(requirement, mapping, pathSet)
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
    const status = dangling
      ? "unchecked"
      : audited && resolved.files.length > 0 && !resolved.files.some((file) => audited.has(file))
        ? "scan"
        : "mapped"
    entries.push({
      id: resolved.id,
      title: resolved.title,
      source: resolved.source,
      subsystems: resolved.subsystems,
      files: resolved.files,
      status,
      reason: dangling
        ? `the requirement names ${anchor.dangling.join(", ")}, which the audit scope does not contain`
        : status === "scan"
          ? "the requirement maps only to docs/config files, which the deterministic scan covers"
          : "",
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
