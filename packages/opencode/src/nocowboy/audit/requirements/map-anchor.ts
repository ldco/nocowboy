import type { Requirement, RequirementMappingInput } from "./types"

const MAX_FILES_PER_REQUIREMENT = 40

export function toPosix(value: string): string {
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

interface Anchor {
  files: string[]
  subsystems: string[]
  dangling: string[]
}

export function anchorRequirement(
  requirement: Requirement,
  tokens: readonly string[],
  mapping: RequirementMappingInput,
  pathSet: ReadonlySet<string>,
): Anchor {
  const files = new Set<string>()
  const subsystems = new Set<string>()
  const dangling = new Set<string>()
  const moduleByName = new Map(mapping.modules.map((module) => [normalizeModuleName(module.name), module]))
  // Refs name where the requirement is stated (`AGENTS.md`), not what it applies
  // to. Treating them as code anchors made every prose rule dangling.
  for (const token of tokens) anchorToken(token, mapping, moduleByName, pathSet, files, subsystems, dangling)
  addProseModules(requirement.text, mapping.modules, subsystems)
  for (const file of requirement.files) {
    const normalized = toPosix(file)
    if (pathSet.has(normalized)) files.add(normalized)
  }
  return { files: [...files].sort(), subsystems: [...subsystems].sort(), dangling: [...dangling].sort() }
}

function anchorToken(
  token: string,
  mapping: RequirementMappingInput,
  moduleByName: ReadonlyMap<string, RequirementMappingInput["modules"][number]>,
  pathSet: ReadonlySet<string>,
  files: Set<string>,
  subsystems: Set<string>,
  dangling: Set<string>,
): void {
  const module = moduleByName.get(normalizeModuleName(token))
  if (module) {
    subsystems.add(module.name)
    return
  }
  if (pathSet.has(token)) {
    files.add(token)
    const owner = moduleFor(token, mapping.modules)
    if (owner) subsystems.add(owner)
    return
  }
  const prefix = token.endsWith("/") ? token : `${token}/`
  const under = mapping.paths.filter((path) => path.startsWith(prefix))
  if (under.length > 0) {
    for (const path of under.slice(0, MAX_FILES_PER_REQUIREMENT)) files.add(path)
    for (const path of under) {
      const owner = moduleFor(path, mapping.modules)
      if (owner) subsystems.add(owner)
    }
    return
  }
  if (isDanglingToken(token)) dangling.add(token)
}

function isDanglingToken(token: string): boolean {
  return token.includes("/") || /\.(?:ts|tsx|js|jsx|py|go|rs|md|json|ya?ml|toml|sql|sh|tf)$/i.test(token)
}

// A module named in prose still anchors the requirement.
function addProseModules(
  text: string,
  modules: RequirementMappingInput["modules"],
  subsystems: Set<string>,
): void {
  const lower = text.toLowerCase()
  for (const module of modules) {
    if (module.name.length < 4) continue
    if (!lower.includes(module.name.toLowerCase())) continue
    if (new RegExp(`(^|[^a-z0-9_-])${escapeRegExp(module.name.toLowerCase())}([^a-z0-9_-]|$)`).test(lower)) {
      subsystems.add(module.name)
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
