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
  buildCodeMask,
  callOpenIndex,
  chainTail,
  identifierChain,
  isCode,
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
  /** Inline `permission: "…"` bindings declared inside the tool body. */
  permissions: string[]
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
  /** Global `subscribeAll` sinks; each one receives every event in the tree. */
  globalSubscribers: string[]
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
  /** Every permission name referenced as `permission: "…"` in the tree. */
  permissionReferences: readonly string[]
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
    const mask = buildCodeMask(file.source, "c")
    const permission = /\bpermission\s*:\s*(["'])([^"']+)\1/g
    // A single-tool file may ask for its permission inside a helper function
    // rather than the define body (`recall.ts`). Multi-tool files stay scoped
    // to the right definition so siblings cannot borrow each other's binding.
    const definitions = [...file.source.matchAll(/\bTool\.define\b/g)].filter((match) => isCode(mask, match.index ?? 0))
    const filePermissions = [...file.source.matchAll(permission)]
      .filter((match) => isCode(mask, match.index ?? 0))
      .map((match) => match[2] ?? "")
    for (const match of definitions) {
      const at = match.index ?? 0
      // `Tool.define<Params, Meta, Service, "id">(` carries type arguments
      // between the name and the call parenthesis, possibly multiline.
      const open = callOpenIndex(file.source, at + match[0].length)
      if (open === undefined) continue
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      const args = splitTopLevel(region.slice(1, -1))
      const rawId = (args[0] ?? "").trim()
      const literal = stringLiteral(rawId)
      const id = literal ?? constants.get(rawId) ?? null
      const inline = [...region.matchAll(permission)].map((entry) => entry[2] ?? "")
      const permissions = definitions.length === 1 ? [...inline, ...filePermissions] : inline
      tools.push({
        id,
        rawId,
        path: file.path,
        line: lineAt(file.source, at),
        hasHandler: /\bexecute\s*[:=]/.test(region),
        permissions: [...new Set(permissions.filter((name) => name.length > 0))],
      })
    }
  }
  return tools
}

/**
 * Permission names referenced anywhere as `permission: "…"`.
 *
 * A permission key is not dead just because no tool declares it: the
 * auto-classifier and agent rulesets are legitimate consumers. The contract
 * only calls a key orphaned when nothing references it.
 */
function extractPermissionReferences(tree: ContractTree): string[] {
  const names = new Set<string>()
  for (const file of tsFiles(tree)) {
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(/\bpermission\s*:\s*(["'])([^"']+)\1/g)) {
      if (!isCode(mask, match.index ?? 0)) continue
      if (match[2]) names.add(match[2])
    }
  }
  return [...names].sort()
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
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(/\bBusEvent\.define\b/g)) {
      const at = match.index ?? 0
      if (!isCode(mask, at)) continue
      const open = callOpenIndex(file.source, at + match[0].length)
      if (open === undefined) continue
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      const type = stringLiteral(splitTopLevel(region.slice(1, -1))[0] ?? "")
      const symbol = precedingSymbol(file.source, at)
      if (!type || !symbol) continue
      definitions.push({ type, symbol, path: file.path, line: lineAt(file.source, at) })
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
    // `Bus.publish` is the module helper; `bus.publish` is the service
    // instance (mcp/index.ts publishes through it).
    const pattern =
      kind === "publish"
        ? /\b(?:Bus|bus)\.publish(?:All|Callback|AllCallback)?\s*\(/g
        : /\b(?:Bus|bus)\.subscribe(?:All|Callback|AllCallback)?\s*\(/g
    for (const file of tsFiles(tree)) {
      if (file.path.endsWith("bus/index.ts")) continue
      const mask = buildCodeMask(file.source, "c")
      for (const match of file.source.matchAll(pattern)) {
        if (!isCode(mask, match.index ?? 0)) continue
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

  // `subscribeAll` receives every event: the HTTP event-replay log and the
  // plugin event hook both fan out from it. When such a sink exists, an emit
  // is delivered by definition; the per-type subscriber check would otherwise
  // report every event in the tree.
  const globalSubscribers: string[] = []
  for (const file of tsFiles(tree)) {
    if (file.path.endsWith("bus/index.ts")) continue
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(
      /(?:\b[A-Za-z_$][\w$]*\.)*(?:Bus|bus)\.subscribeAll(?:Callback)?\s*\(/g,
    )) {
      if (!isCode(mask, match.index ?? 0)) continue
      globalSubscribers.push(`${file.path}:${lineAt(file.source, match.index ?? 0)}`)
    }
  }

  return { definitions, emits, subscribers, globalSubscribers, unresolved }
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

function importedSpecifiers(source: string, mask: Uint8Array): string[] {
  const specifiers: string[] = []
  for (const match of source.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
    if (isCode(mask, match.index ?? 0)) specifiers.push(match[1] ?? "")
  }
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    if (isCode(mask, match.index ?? 0)) specifiers.push(match[1] ?? "")
  }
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
    for (const specifier of importedSpecifiers(file.source, buildCodeMask(file.source, "c"))) {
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
      const resolved = resolveImport(tree, file.path, imported.specifier)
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
    const array = file.source.match(/\bBUILTIN_SKILLS\s*(?::[^=\n]+)?=\s*\[/)
    if (!array || !isCode(buildCodeMask(file.source, "c"), array.index ?? 0)) continue
    registryPath = registryPath ?? file.path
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
    permissionReferences: extractPermissionReferences(tree),
    events: extractEvents(tree),
    commands: extractCommands(tree),
    skills: extractSkills(tree),
  }
}
