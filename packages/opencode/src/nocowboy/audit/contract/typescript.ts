/**
 * TypeScript registry adapter.
 *
 * The harness registers tools (`Tool.define`), permission keys
 * (`Schema.Struct` in the permission config), bus events (`BusEvent.define`),
 * CLI commands (`commands = [...]`) and built-in skills (`BUILTIN_SKILLS`).
 * This adapter reads those registries from source text and returns facts plus
 * an explicit unresolved list. It never decides severity: `rules/contract.ts`
 * owns the contract rules, so a second language adapter can feed the same
 * rules without duplicating them.
 */

import type { ContractTree } from "./files"
import { baseName, dirName, extensionOf, resolveImport, resolveModuleFile } from "./files"
import {
  balancedRegion,
  chainTail,
  identifierChain,
  lineAt,
  objectTopLevelKeys,
  objectTopLevelStrings,
  precedingSymbol,
  splitTopLevel,
  stringLiteral,
} from "./text"

const TS_EXTENSIONS: ReadonlySet<string> = new Set(["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"])

interface ToolFact {
  /** Literal id, or `null` when the id is an expression this adapter cannot resolve. */
  id: string | null
  rawId: string
  path: string
  line: number
  /** The definition supplies an `execute` handler. */
  hasHandler: boolean
}

interface PermissionFact {
  name: string
  path: string
  line: number
}

interface EventDefinitionFact {
  type: string
  symbol: string
  path: string
  line: number
}

interface EventReferenceFact {
  type: string
  path: string
  line: number
}

interface EventFacts {
  definitions: EventDefinitionFact[]
  emits: EventReferenceFact[]
  subscribers: EventReferenceFact[]
  unresolved: string[]
}

interface CommandEntryFact {
  name: string
  specifier: string
  /** Resolved module path, or `undefined` when the import target is missing. */
  resolved: string | undefined
  path: string
  line: number
}

interface CommandFileFact {
  name: string
  path: string
  line: number
}

interface CommandFacts {
  registryPath: string | undefined
  entries: CommandEntryFact[]
  files: CommandFileFact[]
}

interface SkillEntryFact {
  name: string
  path: string
  line: number
  /** Import specifier of the skill content, when it is file-backed. */
  specifier: string | undefined
  resolved: string | undefined
}

interface SkillFileFact {
  path: string
}

interface SkillFacts {
  registryPath: string | undefined
  entries: SkillEntryFact[]
  files: SkillFileFact[]
}

interface TypeScriptContractFacts {
  tools: ToolFact[]
  permissions: PermissionFact[]
  permissionSource: string | undefined
  toolPermissions: Readonly<Record<string, string>>
  events: EventFacts
  commands: CommandFacts
  skills: SkillFacts
}

function tsFiles(tree: ContractTree) {
  return tree.files.filter((file) => TS_EXTENSIONS.has(extensionOf(file.path)))
}

/** File-local string constants, so `Tool.define(SOME_ID, …)` can resolve. */
function stringConstants(file: { path: string; source: string }): ReadonlyMap<string, string> {
  const constants = new Map<string, string>()
  for (const match of file.source.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`]*)\2/g)) {
    if (match[1] && match[3] !== undefined) constants.set(match[1], match[3])
  }
  return constants
}

function extractTools(tree: ContractTree): ToolFact[] {
  const tools: ToolFact[] = []
  for (const file of tsFiles(tree)) {
    const constants = stringConstants(file)
    for (const match of file.source.matchAll(/\bTool\.define\s*\(/g)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      const args = splitTopLevel(region.slice(1, -1))
      const rawId = (args[0] ?? "").trim()
      const literal = stringLiteral(rawId)
      const id = literal ?? constants.get(rawId) ?? null
      tools.push({
        id,
        rawId,
        path: file.path,
        line: lineAt(file.source, match.index ?? 0),
        hasHandler: /\bexecute\s*[:=]/.test(region),
      })
    }
  }
  return tools
}

function permissionFiles(tree: ContractTree) {
  return tsFiles(tree).filter((file) => {
    const base = baseName(file.path)
    if (base === "permission.ts" && file.path.includes("/config/")) return true
    if (base === "permissions.ts" && file.path.includes("/permission/")) return true
    return false
  })
}

function extractPermissions(tree: ContractTree): { permissions: PermissionFact[]; source: string | undefined } {
  const permissions: PermissionFact[] = []
  let source: string | undefined
  for (const file of permissionFiles(tree)) {
    const struct = file.source.search(/\bSchema\.Struct\s*\(/)
    if (struct === -1) continue
    const paren = file.source.indexOf("(", struct)
    const brace = file.source.indexOf("{", paren)
    if (paren === -1 || brace === -1) continue
    source = source ?? file.path
    for (const name of objectTopLevelKeys(file.source, brace)) {
      const at = file.source.indexOf(`${name}:`, brace)
      permissions.push({ name, path: file.path, line: lineAt(file.source, at === -1 ? brace : at) })
    }
  }
  return { permissions, source }
}

function extractToolPermissions(tree: ContractTree): Record<string, string> {
  const mapping: Record<string, string> = {}
  for (const file of tsFiles(tree)) {
    const match = file.source.match(/\bTOOL_PERMISSIONS\s*(?::[^=\n]+)?=\s*\{/)
    if (!match) continue
    const brace = (match.index ?? 0) + match[0].length - 1
    for (const [tool, permission] of objectTopLevelStrings(file.source, brace)) mapping[tool] = permission
  }
  return mapping
}

function extractEvents(tree: ContractTree): EventFacts {
  const definitions: EventDefinitionFact[] = []
  for (const file of tsFiles(tree)) {
    if (file.path.endsWith("bus/bus-event.ts")) continue
    for (const match of file.source.matchAll(/\bBusEvent\.define\s*\(/g)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      const type = stringLiteral(splitTopLevel(region.slice(1, -1))[0] ?? "")
      const symbol = precedingSymbol(file.source, match.index ?? 0)
      if (!type || !symbol) continue
      definitions.push({ type, symbol, path: file.path, line: lineAt(file.source, match.index ?? 0) })
    }
  }

  const byType = new Map(definitions.map((definition) => [definition.type, definition.type]))
  const bySymbol = new Map<string, string[]>()
  for (const definition of definitions) {
    const list = bySymbol.get(definition.symbol) ?? []
    list.push(definition.type)
    bySymbol.set(definition.symbol, list)
  }

  const resolve = (ref: string): string | undefined => {
    if (byType.has(ref)) return ref
    const candidates = bySymbol.get(chainTail(ref))
    return candidates?.length === 1 ? candidates[0] : undefined
  }

  const emits: EventReferenceFact[] = []
  const subscribers: EventReferenceFact[] = []
  const unresolved: string[] = []
  const scanReferences = (
    kind: "publish" | "subscribe",
    target: EventReferenceFact[],
  ): void => {
    const pattern =
      kind === "publish"
        ? /\bBus\.publish(?:All|Callback|AllCallback)?\s*\(/g
        : /\bBus\.subscribe(?:All|Callback|AllCallback)?\s*\(/g
    for (const file of tsFiles(tree)) {
      if (file.path.endsWith("bus/index.ts")) continue
      for (const match of file.source.matchAll(pattern)) {
        const open = (match.index ?? 0) + match[0].length - 1
        const region = balancedRegion(file.source, open, { open: "(", close: ")" })
        if (!region) continue
        const args = splitTopLevel(region.slice(1, -1))
        // `publish(ctx, Event, payload)` / `subscribe(Event, handler)`: the
        // event reference is a plain identifier chain or a string literal.
        for (const arg of args) {
          const literal = stringLiteral(arg)
          const chain = literal ?? identifierChain(arg)
          if (!chain) continue
          if (!literal && arg.trim() !== chain) continue
          const type = resolve(chain)
          if (!type) {
            if (literal) unresolved.push(`${file.path}:${lineAt(file.source, match.index ?? 0)} ${literal}`)
            continue
          }
          target.push({ type, path: file.path, line: lineAt(file.source, match.index ?? 0) })
        }
      }
    }
  }
  scanReferences("publish", emits)
  scanReferences("subscribe", subscribers)
  return { definitions, emits, subscribers, unresolved }
}

interface NamedImport {
  specifier: string
}

function namedImports(source: string): Map<string, NamedImport> {
  const imports = new Map<string, NamedImport>()
  for (const match of source.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    const specifier = match[2] ?? ""
    for (const segment of (match[1] ?? "").split(",")) {
      const part = segment.trim().replace(/^type\s+/, "")
      if (!part) continue
      const [original, alias] = part.split(/\s+as\s+/)
      const local = (alias ?? original ?? "").trim()
      if (local) imports.set(local, { specifier })
    }
  }
  for (const match of source.matchAll(/\bimport\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/g)) {
    if (match[1]) imports.set(match[1], { specifier: match[2] ?? "" })
  }
  return imports
}

function importedSpecifiers(source: string): string[] {
  const specifiers: string[] = []
  for (const match of source.matchAll(/\bfrom\s*["']([^"']+)["']/g)) specifiers.push(match[1] ?? "")
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.push(match[1] ?? "")
  return specifiers.filter((specifier) => specifier.length > 0)
}

/** Everything reachable from a command registry through static or dynamic imports. */
function reachableModules(tree: ContractTree, roots: readonly string[]): Set<string> {
  const byPath = new Map(tree.files.map((file) => [file.path, file]))
  const reachable = new Set<string>()
  const queue = [...roots]
  while (queue.length > 0) {
    const current = queue.pop()
    if (!current || reachable.has(current)) continue
    reachable.add(current)
    const file = byPath.get(current)
    if (!file) continue
    for (const specifier of importedSpecifiers(file.source)) {
      const resolved = resolveImport(tree, current, specifier)
      if (resolved && !reachable.has(resolved)) queue.push(resolved)
    }
  }
  return reachable
}

function isCommandRegistry(path: string): boolean {
  const base = baseName(path)
  if (base === "commands.ts") return true
  return base === "registry.ts" && path.includes("/cli/")
}

function extractCommands(tree: ContractTree): CommandFacts {
  const entries: CommandEntryFact[] = []
  let registryPath: string | undefined
  for (const file of tsFiles(tree)) {
    if (baseName(file.path) !== "commands.ts") continue
    const array = file.source.match(/\bexport\s+const\s+commands\s*=\s*\[/)
    if (!array) continue
    registryPath = registryPath ?? file.path
    const open = (array.index ?? 0) + array[0].length - 1
    const region = balancedRegion(file.source, open, { open: "[", close: "]" })
    if (!region) continue
    const imports = namedImports(file.source)
    for (const item of splitTopLevel(region.slice(1, -1))) {
      if (item.startsWith("...")) continue
      const name = identifierChain(item)
      if (!name || item.trim() !== name) continue
      const imported = imports.get(name)
      if (!imported) continue
      const resolved = resolveModuleFile(tree, file.path, imported.specifier)
      entries.push({
        name,
        specifier: imported.specifier,
        resolved,
        path: file.path,
        line: lineAt(file.source, file.source.indexOf(name, open)),
      })
    }
  }

  const files: CommandFileFact[] = []
  const roots = tsFiles(tree)
    .filter((file) => isCommandRegistry(file.path))
    .map((file) => file.path)
  const reachable = reachableModules(tree, roots)
  const registryDirs = new Set(
    [...reachable].filter((path) => path.includes("/cli/cmd/")).map((path) => dirName(path)),
  )
  for (const file of tsFiles(tree)) {
    if (!registryDirs.has(dirName(file.path)) || reachable.has(file.path)) continue
    for (const match of file.source.matchAll(/\bexport\s+const\s+([A-Z]\w*Command)\s*(?::[^=\n]+)?=/g)) {
      files.push({ name: match[1] ?? "", path: file.path, line: lineAt(file.source, match.index ?? 0) })
    }
  }
  return { registryPath, entries, files }
}

function extractSkills(tree: ContractTree): SkillFacts {
  const entries: SkillEntryFact[] = []
  let registryPath: string | undefined
  const resolvedFiles = new Set<string>()
  for (const file of tsFiles(tree)) {
    if (baseName(file.path) !== "builtin.ts" || !file.source.includes("BUILTIN_SKILLS")) continue
    registryPath = registryPath ?? file.path
    const array = file.source.match(/\bBUILTIN_SKILLS\s*(?::[^=\n]+)?=\s*\[/)
    if (!array) continue
    const open = (array.index ?? 0) + array[0].length - 1
    const region = balancedRegion(file.source, open, { open: "[", close: "]" })
    if (!region) continue
    const imports = namedImports(file.source)
    for (const item of splitTopLevel(region.slice(1, -1))) {
      const name = item.match(/\bname\s*:\s*(["'])([^"']+)\1/)?.[2]
      if (!name) continue
      const content = item.match(/\bcontent\s*:\s*([A-Za-z_$][\w$]*)/)?.[1]
      if (!content) continue
      const specifier = imports.get(content)?.specifier
      const resolved = specifier ? resolveModuleFile(tree, file.path, specifier) : undefined
      if (resolved) resolvedFiles.add(resolved)
      entries.push({
        name,
        path: file.path,
        line: lineAt(file.source, file.source.indexOf(name, open)),
        specifier,
        resolved,
      })
    }
  }

  const files: SkillFileFact[] = []
  if (registryPath) {
    const dir = dirName(registryPath)
    for (const path of tree.paths) {
      if (dirName(path) !== dir || extensionOf(path) !== "md" || resolvedFiles.has(path)) continue
      files.push({ path })
    }
  }
  return { registryPath, entries, files }
}

/** Read every TypeScript contract registry in the tree. */
export function analyzeTypeScriptContracts(tree: ContractTree): TypeScriptContractFacts {
  const { permissions, source } = extractPermissions(tree)
  return {
    tools: extractTools(tree),
    permissions,
    permissionSource: source,
    toolPermissions: extractToolPermissions(tree),
    events: extractEvents(tree),
    commands: extractCommands(tree),
    skills: extractSkills(tree),
  }
}
