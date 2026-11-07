/**
 * Deterministic knowledge-graph audit rules.
 *
 * Four rules read the graph the knowledge-graph engine already builds, so they
 * cost zero tokens and cover the whole tree:
 *
 *   - `import-cycles` — strongly connected components over exact import edges;
 *   - `layer-violations` — a UI file importing a Data or API file;
 *   - `dead-exports` — an exported definition with no incoming use outside the
 *     entrypoint allowlist;
 *   - `unreachable-symbols` — a non-exported callable with no path from an
 *     entrypoint or an exported symbol, counting only exact call edges.
 *
 * Confidence is honest. A heuristic import is not a proven dependency and a
 * heuristic call is not proof of reachability, so both are excluded where a
 * rule needs proof. Every finding is a contract-valid `AuditFinding`; legacy
 * findings live in the tracked baseline (`audit/baseline.ts`).
 *
 * The language matrix (`audit/languages.ts`) decides which files the adapter
 * can read. A file without a structured AST is listed in the coverage report,
 * never skipped silently.
 */

import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { AstDefinition } from "@nocowboy/indexing"
import { buildAstGraph } from "../../knowledge-graph/ast"
import {
  buildImportGraph,
  joinImportPath,
  resolveFileCandidates,
  SOURCE_EXTENSIONS,
} from "../../knowledge-graph/importer"
import { DEFAULT_LAYER_RULES } from "../../knowledge-graph/layers"
import type { GraphSnapshot, LayerRule } from "../../knowledge-graph/provider"
import { createFinding, dedupeFindings, type AuditFinding } from "../finding"
import {
  classifyLanguageCoverage,
  isStructuredPath,
  LANGUAGE_CAPABILITIES,
  listAuditSourceFiles,
  renderCapabilityMatrix,
  renderLanguageCoverage,
  type LanguageCapability,
  type LanguageCoverage,
} from "../capability"
import type { AuditRule } from "../registry"

/** Graph rules are language-independent; `any` mirrors the RENAR convention. */
export const GRAPH_LANGUAGE = "any"
export const GRAPH_RULE_VERSION = "1.0.0"
export const GRAPH_REPRO = "bun scripts/graph-audit.ts"

export const GRAPH_RULE_IDS = {
  importCycles: "graph/import-cycles",
  layerViolations: "graph/layer-violations",
  deadExports: "graph/dead-exports",
  unreachableSymbols: "graph/unreachable-symbols",
} as const

export type GraphRuleId = (typeof GRAPH_RULE_IDS)[keyof typeof GRAPH_RULE_IDS]

/** Registry entries. Appended to `CORE_RULES`; never rewritten in place. */
export const GRAPH_RULES: readonly AuditRule[] = [
  {
    language: GRAPH_LANGUAGE,
    id: GRAPH_RULE_IDS.importCycles,
    version: GRAPH_RULE_VERSION,
    scope: "repository import graph built by `buildImportGraph`",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: GRAPH_LANGUAGE,
    id: GRAPH_RULE_IDS.layerViolations,
    version: GRAPH_RULE_VERSION,
    scope: "UI imports resolving to Data/API files by `DEFAULT_LAYER_RULES`",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: GRAPH_LANGUAGE,
    id: GRAPH_RULE_IDS.deadExports,
    version: GRAPH_RULE_VERSION,
    scope: "exported definitions with no incoming use outside the entrypoint allowlist",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: GRAPH_LANGUAGE,
    id: GRAPH_RULE_IDS.unreachableSymbols,
    version: GRAPH_RULE_VERSION,
    scope: "non-exported callables with no exact call path from an entrypoint or export",
    detector: "deterministic",
    autofixable: false,
  },
]

/**
 * Explicit entrypoint allowlist. These files are roots of reachability and
 * their exports are public surface, not dead code. Tests are entrypoints too:
 * an export consumed only by a test is still consumed.
 */
export const DEFAULT_ENTRYPOINT_PATTERNS: readonly RegExp[] = [
  /(^|\/)index\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/,
  /(^|\/)main\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/,
  /(^|\/)(?:bin|cli|commands?|scripts?|script)\//,
  /(^|\/)(?:test|tests|__tests__|spec|specs)\//,
  // Runnable ADR evidence scripts execute at module scope; they are roots.
  /(^|\/)docs\/adr\/spikes\//,
  /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/,
  /\.gen\.[cm]?[jt]sx?$/,
  /\.d\.ts$/,
  /\.config\.[cm]?[jt]s$/,
]

export function isEntrypoint(path: string, patterns: readonly RegExp[] = DEFAULT_ENTRYPOINT_PATTERNS): boolean {
  const normalized = path.replace(/\\/g, "/")
  return patterns.some((pattern) => pattern.test(normalized))
}

/**
 * The project's TypeScript path aliases. `buildImportGraph` intentionally drops
 * bare specifiers; the dead-export rule would then mistake alias imports for no
 * imports at all. The defaults match this repository's `tsconfig.json`; callers
 * can override them.
 */
export interface ImportAlias {
  prefix: string
  /** Repository-relative target directory, with a trailing slash. */
  target: string
}

export const DEFAULT_IMPORT_ALIASES: readonly ImportAlias[] = [
  { prefix: "@/", target: "packages/opencode/src/" },
  { prefix: "@tui/", target: "packages/opencode/src/cli/cmd/tui/" },
  { prefix: "@test/", target: "packages/opencode/test/" },
]

/** A workspace package's public entry map, used to resolve bare imports. */
export interface WorkspacePackage {
  name: string
  /** Repository-relative package directory, without a trailing slash. */
  dir: string
  exports: Record<string, unknown>
  /** `package.json#main`, when present. */
  main?: string
  /** `package.json#types`, when present. */
  types?: string
}

function readWorkspacePackage(root: string, dir: string): WorkspacePackage | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf-8")) as {
      name?: unknown
      exports?: unknown
      main?: unknown
      types?: unknown
    }
    if (typeof pkg.name !== "string" || !pkg.name) return undefined
    const exportsField =
      pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)
        ? (pkg.exports as Record<string, unknown>)
        : typeof pkg.exports === "string"
          ? { ".": pkg.exports }
          : {}
    return {
      name: pkg.name,
      dir,
      exports: exportsField,
      ...(typeof pkg.main === "string" ? { main: pkg.main } : {}),
      ...(typeof pkg.types === "string" ? { types: pkg.types } : {}),
    }
  } catch {
    return undefined
  }
}

/** Discover workspace packages under `packages/` plus the root package. */
export function loadWorkspacePackages(root: string): WorkspacePackage[] {
  const packages: WorkspacePackage[] = []
  const rootPackage = readWorkspacePackage(root, ".")
  if (rootPackage) packages.push(rootPackage)
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return
    let entries: string[]
    try {
      entries = readdirSync(join(root, dir))
    } catch {
      return
    }
    for (const name of entries) {
      if (name === "node_modules" || name.startsWith(".")) continue
      const next = `${dir}/${name}`
      let stat
      try {
        stat = statSync(join(root, next))
      } catch {
        continue
      }
      if (!stat.isDirectory()) continue
      const found = readWorkspacePackage(root, next)
      if (found) packages.push(found)
      walk(next, depth + 1)
    }
  }
  walk("packages", 0)
  return packages.sort((a, b) => b.name.length - a.name.length)
}

/** Every string target inside a package `exports` value (conditions included). */
function exportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap(exportTargets)
  if (!value || typeof value !== "object") return []
  return Object.values(value as Record<string, unknown>).flatMap(exportTargets)
}

/**
 * Files a package publishes as its public surface: every explicit `exports`
 * target plus `main`/`types`. A wildcard target (`"./*": "./src/*.ts"`) is
 * deliberately ignored — it would make the whole `src` tree public and erase
 * the dead-export rule's value; an explicit subpath is a deliberate public
 * contract.
 *
 * The audit cannot see an external consumer, so "nobody imports it" is not
 * proof of dead code for these files. Internal files reachable only through a
 * barrel are still audited: a barrel re-export marks exactly the re-exported
 * symbols used, and the rest really are dead.
 */
export function loadPackageEntryFiles(root: string, files: ReadonlySet<string>): Set<string> {
  const entry = new Set<string>()
  for (const pkg of loadWorkspacePackages(root)) {
    const targets = Object.entries(pkg.exports)
      .filter(([subpath]) => !subpath.includes("*"))
      .flatMap(([, value]) => exportTargets(value))
    if (pkg.main) targets.push(pkg.main)
    if (pkg.types) targets.push(pkg.types)
    for (const target of targets) {
      if (!target.startsWith("./") || target.includes("*")) continue
      for (const candidate of packageCandidates(pkg, target, files)) entry.add(candidate)
    }
  }
  return entry
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  for (const key of ["import", "module", "default", "types", "require"]) {
    const candidate = record[key]
    if (typeof candidate === "string") return candidate
  }
  return undefined
}

function exportsTarget(pkg: WorkspacePackage, subpath: string): string | undefined {
  const direct = stringValue(pkg.exports[subpath])
  if (direct) return direct
  for (const key of Object.keys(pkg.exports)) {
    if (!key.includes("*")) continue
    const [prefix, suffix = ""] = key.split("*")
    if (!subpath.startsWith(prefix ?? "") || !subpath.endsWith(suffix)) continue
    const middle = subpath.slice((prefix ?? "").length, subpath.length - suffix.length)
    const value = stringValue(pkg.exports[key])
    if (value) return value.replace("*", middle)
  }
  return subpath === "." ? "./src/index.ts" : undefined
}

function packageCandidates(pkg: WorkspacePackage, target: string, files: ReadonlySet<string>): string[] {
  const cleaned = target.replace(/^\.\//, "")
  const withoutExtension = cleaned.replace(/\.(?:js|mjs|cjs)$/, "")
  const bases = new Set<string>()
  bases.add(`${pkg.dir}/${cleaned}`)
  bases.add(`${pkg.dir}/${withoutExtension}`)
  // Published maps point at dist; the audit reads source.
  if (cleaned.startsWith("dist/")) {
    const source = cleaned.slice("dist/".length)
    bases.add(`${pkg.dir}/src/${source}`)
    bases.add(`${pkg.dir}/src/${source.replace(/\.(?:js|mjs|cjs)$/, "")}`)
  }
  const candidates = new Set<string>()
  for (const base of bases) {
    for (const candidate of resolveFileCandidates(base, files)) candidates.add(candidate)
  }
  return [...candidates].sort()
}

function resolveWorkspacePackage(
  specifier: string,
  packages: readonly WorkspacePackage[],
  files: ReadonlySet<string>,
): string[] {
  for (const pkg of packages) {
    if (specifier !== pkg.name && !specifier.startsWith(`${pkg.name}/`)) continue
    const subpath = specifier === pkg.name ? "." : `./${specifier.slice(pkg.name.length + 1)}`
    const target = exportsTarget(pkg, subpath)
    if (!target) return []
    return packageCandidates(pkg, target, files)
  }
  return []
}

export interface GraphAuditOptions {
  layerRules?: readonly LayerRule[]
  entrypointPatterns?: readonly RegExp[]
  importAliases?: readonly ImportAlias[]
}

export interface GraphAuditStats {
  files: number
  structuredFiles: number
  findings: number
  durationMs: number
}

export interface GraphAuditResult {
  root: string
  findings: AuditFinding[]
  coverage: LanguageCoverage
  capabilities: readonly LanguageCapability[]
  snapshot: GraphSnapshot
  stats: GraphAuditStats
}

interface ExportedDefinition {
  /** Name of the symbol node in the file (`path#localName`). */
  localName: string
  /** Name consumers import (`default` for a default export). */
  exportName: string
  /** 1-based line of the export statement. */
  line: number
  isDefault: boolean
  /**
   * Exported namespaces this declaration is a member of, outermost first.
   * A member is reachable through `Namespace.member` while the namespace is
   * used, so it is not a dead export even when no `import { member }` exists.
   */
  namespaces?: string[]
}

/** One brace-delimited `namespace`/`module` block in a file. */
interface NamespaceBlock {
  name: string
  /** Offset of the first body character (after `{`). */
  start: number
  /** Offset just past the closing `}`. */
  end: number
  /** False for a namespace that is not exported from the module. */
  exported: boolean
}

const NAMESPACE_HEADER = /\b(export\s+)?(?:declare\s+)?(?:namespace|module)\s+([A-Za-z_$][\w$]*)\s*\{/g

/**
 * Namespace blocks of a masked source. A declaration inside a namespace is an
 * export of that namespace, not of the module: it is only reachable through the
 * namespace binding. Without this, `export namespace N { export const x }`
 * produces a separate `x` export of the file and every member is reported dead
 * even though consumers reach it as `N.x`.
 */
function namespaceBlocks(code: string): NamespaceBlock[] {
  const blocks: NamespaceBlock[] = []
  for (const match of code.matchAll(NAMESPACE_HEADER)) {
    const open = (match.index ?? 0) + match[0].length
    let depth = 1
    let index = open
    while (index < code.length && depth > 0) {
      const char = code[index]
      if (char === "{") depth += 1
      else if (char === "}") depth -= 1
      index += 1
    }
    blocks.push({ name: match[2] ?? "", start: open, end: index, exported: match[1] !== undefined })
  }
  return blocks
}

/** 1-based line for a character offset. */
function lineAt(source: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < source.length; i++) if (source.charCodeAt(i) === 10) line++
  return line
}

/** Index just past the quoted string that starts at `start` (the quote). */
function skipQuoted(source: string, start: number): number {
  const quote = source[start]
  let index = start + 1
  while (index < source.length) {
    const current = source[index]
    if (current === "\\") {
      index += 2
      continue
    }
    if (current === quote) return index + 1
    if (quote !== "`" && current === "\n") return index
    index += 1
  }
  return index
}

/**
 * A `/` starts a regex literal only where a value cannot end; after an
 * identifier, number, `)` or `]` it is division. This is the standard
 * approximation and is enough to keep the scanner aligned.
 */
const VALUE_END = /[A-Za-z0-9_$)\]]/

/**
 * Index just past the regex literal that starts at `start` (the `/`). Escapes
 * and `[ … ]` character classes are tracked, so a `/`, quote or backtick inside
 * the pattern never ends it.
 */
function regexEnd(source: string, start: number): number {
  let index = start + 1
  let inClass = false
  while (index < source.length) {
    const current = source[index]
    if (current === "\\") {
      index += 2
      continue
    }
    if (current === "[") inClass = true
    else if (current === "]") inClass = false
    else if (current === "/" && !inClass) {
      index += 1
      return index
    } else if (current === "\n") return index
    index += 1
  }
  return index
}

/**
 * End of the template literal that starts at `start` (the opening backtick):
 * the index just past its closing backtick.
 *
 * A `${ … }` expression is scanned as code with its own brace depth, so a
 * nested template literal inside an interpolation closes at its own backtick
 * instead of ending the outer literal. The expression is real code: strings,
 * comments and regex literals are skipped with the same rules as the top-level
 * scanner. Without the regex branch a `/` inside `${}` (for example
 * `${value.replace(/`/g, "'")}`) starts a pattern whose quotes and backticks
 * would open frames, so the scanner desynchronises and blanks the rest of the
 * file — which hides real exports and makes the audit report a false clean.
 */
function templateEnd(source: string, start: number): number {
  type Frame = { kind: "template" } | { kind: "expression"; depth: number; lastSignificant: string }
  const stack: Frame[] = [{ kind: "template" }]
  let index = start + 1
  const closeTemplate = (): void => {
    stack.pop()
    index += 1
    const parent = stack[stack.length - 1]
    if (parent?.kind === "expression") parent.lastSignificant = "x"
  }
  while (index < source.length && stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (!frame) break
    const char = source[index]
    if (frame.kind === "template") {
      if (char === "\\") {
        index += 2
        continue
      }
      if (char === "`") {
        closeTemplate()
        continue
      }
      if (char === "$" && source[index + 1] === "{") {
        stack.push({ kind: "expression", depth: 0, lastSignificant: "" })
        index += 2
        continue
      }
      index += 1
      continue
    }
    if (char === "`") {
      stack.push({ kind: "template" })
      index += 1
      continue
    }
    if (char === '"' || char === "'") {
      index = skipQuoted(source, index)
      frame.lastSignificant = "x"
      continue
    }
    if (char === "/" && source[index + 1] === "/") {
      index += 2
      while (index < source.length && source[index] !== "\n") index++
      continue
    }
    if (char === "/" && source[index + 1] === "*") {
      index += 2
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index++
      index = Math.min(index + 2, source.length)
      continue
    }
    if (char === "/" && !VALUE_END.test(frame.lastSignificant)) {
      index = regexEnd(source, index)
      frame.lastSignificant = "x"
      continue
    }
    if (char === "{") {
      frame.depth += 1
      frame.lastSignificant = char
      index += 1
      continue
    }
    if (char === "}") {
      if (frame.depth === 0) {
        stack.pop()
        index += 1
        continue
      }
      frame.depth -= 1
      frame.lastSignificant = char
      index += 1
      continue
    }
    if (!/\s/.test(char ?? "")) frame.lastSignificant = char ?? ""
    index += 1
  }
  return index
}

/**
 * Blank out comments and template literals — and, when `maskStrings` is set,
 * ordinary string and regex bodies as well — while preserving every offset and
 * line break.
 *
 * The export and import scans below match raw source text. Without masking, a
 * code sample inside a doc comment (`@example export const Foo = …`) is read as
 * a real declaration, and the dead-export rule reports a symbol that never
 * existed. Template literals are always masked: their text cannot be a module
 * import, and a nested `${` … `}` would otherwise desynchronise the scanner.
 * Ordinary strings stay visible when `maskStrings` is false because an import
 * specifier is a string. Offsets are preserved, so `lineAt` stays correct.
 */
function maskSource(source: string, maskStrings: boolean): string {
  const out = source.split("")
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index++) if (out[index] !== "\n") out[index] = " "
  }
  let lastSignificant = ""
  let index = 0
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === "/" && next === "/") {
      const start = index
      index += 2
      while (index < source.length && source[index] !== "\n") index++
      blank(start, index)
      continue
    }
    if (char === "/" && next === "*") {
      const start = index
      index += 2
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index++
      index = Math.min(index + 2, source.length)
      blank(start, index)
      continue
    }
    if (char === "/" && !VALUE_END.test(lastSignificant)) {
      const start = index
      index = regexEnd(source, index)
      if (maskStrings) blank(start, index)
      lastSignificant = "x"
      continue
    }
    if (char === "`") {
      const start = index
      index = templateEnd(source, index)
      blank(start, index)
      lastSignificant = "x"
      continue
    }
    if (char === '"' || char === "'") {
      const start = index
      index = skipQuoted(source, index)
      if (maskStrings) blank(start, index)
      lastSignificant = "x"
      continue
    }
    if (!/\s/.test(char ?? "")) lastSignificant = char ?? ""
    index += 1
  }
  return out.join("")
}

const EXPORT_DECLARATION =
  /\bexport\s+(?:(default)\s+)?(?:(?:declare|abstract)\s+)*(?:async\s+)?(?:function\s*\*?|class|const\s+enum|const|let|var|interface|type|enum|namespace|module)\s+([A-Za-z_$][\w$]*)/g

function parseNamedSpecifiers(list: string): string[] {
  const names: string[] = []
  for (const raw of list.split(",")) {
    const part = raw.trim().replace(/^type\s+/, "")
    if (!part) continue
    const original = part.split(/\s+as\s+/)[0]?.trim()
    if (original && /^[A-Za-z_$][\w$]*$/.test(original)) names.push(original)
  }
  return names
}

/**
 * Exported definitions of a file. Direct declarations are exports even when the
 * definition query does not capture their kind (TS does not capture plain
 * `const`); a named `export { … }` list only counts when the local name really
 * has a definition, so re-exporting an imported binding is not mistaken for a
 * declared symbol.
 */
function extractExports(source: string, definitions: readonly AstDefinition[]): ExportedDefinition[] {
  const defined = new Set(definitions.map((definition) => definition.name))
  const found = new Map<string, ExportedDefinition>()
  const code = maskSource(source, true)

  const blocks = namespaceBlocks(code)

  /**
   * Enclosing exported namespaces of an offset, outermost first. A declaration
   * inside a non-exported namespace is not a module export at all, so it is
   * skipped by the caller.
   */
  const namespaceChain = (offset: number): string[] | undefined => {
    const enclosing = blocks.filter((block) => offset >= block.start && offset < block.end)
    if (enclosing.some((block) => !block.exported)) return undefined
    return enclosing.sort((left, right) => left.start - right.start).map((block) => block.name)
  }

  const add = (
    localName: string,
    exportName: string,
    line: number,
    isDefault: boolean,
    namespaces?: string[],
  ): void => {
    const key = `${localName}\u0000${exportName}`
    if (found.has(key)) return
    found.set(key, { localName, exportName, line, isDefault, ...(namespaces && namespaces.length > 0 ? { namespaces } : {}) })
  }

  for (const match of code.matchAll(EXPORT_DECLARATION)) {
    const name = match[2]
    if (!name || name === "enum") continue
    const namespaces = namespaceChain(match.index ?? 0)
    if (namespaces === undefined) continue
    const isDefault = match[1] === "default"
    add(name, isDefault ? "default" : name, lineAt(source, match.index ?? 0), isDefault, namespaces)
  }

  const REEXPORT_ONLY = /\bexport\s+(?:type\s+)?\{([^}]*)\}(?!\s*from\b)/g
  for (const match of code.matchAll(REEXPORT_ONLY)) {
    const namespaces = namespaceChain(match.index ?? 0)
    if (namespaces === undefined) continue
    const line = lineAt(source, match.index ?? 0)
    for (const localName of parseNamedSpecifiers(match[1] ?? "")) {
      if (!defined.has(localName)) continue
      add(localName, localName, line, false, namespaces)
    }
  }

  return [...found.values()].sort((a, b) => a.line - b.line || a.localName.localeCompare(b.localName))
}

function dirnamePosix(path: string): string {
  const index = path.lastIndexOf("/")
  return index === -1 ? "" : path.slice(0, index)
}

/** Resolve a relative or aliased specifier to every candidate file. */
function resolveImportTargets(
  importer: string,
  specifier: string,
  files: ReadonlySet<string>,
  aliases: readonly ImportAlias[],
  packages: readonly WorkspacePackage[],
): string[] {
  if (specifier.startsWith(".")) {
    return resolveFileCandidates(joinImportPath(dirnamePosix(importer), specifier), files)
  }
  for (const alias of aliases) {
    if (!specifier.startsWith(alias.prefix)) continue
    return resolveFileCandidates(joinImportPath(alias.target, specifier.slice(alias.prefix.length)), files)
  }
  return resolveWorkspacePackage(specifier, packages, files)
}

interface ImportClause {
  defaults: string[]
  named: string[]
  namespace: boolean
}

function parseImportClause(clause: string): ImportClause {
  let rest = clause.trim().replace(/^type\s+/, "")
  const result: ImportClause = { defaults: [], named: [], namespace: false }
  const namespace = rest.match(/\*\s*as\s+[A-Za-z_$][\w$]*/)
  if (namespace) {
    result.namespace = true
    rest = rest.replace(namespace[0], "")
  }
  const braces = rest.match(/\{([^}]*)\}/)
  if (braces) {
    result.named = parseNamedSpecifiers(braces[1] ?? "")
    rest = rest.replace(braces[0], "")
  }
  for (const token of rest.split(/[\s,]+/)) {
    if (/^[A-Za-z_$][\w$]*$/.test(token)) result.defaults.push(token)
  }
  return result
}

/**
 * Symbol ids used by imports/re-exports. A symbol is used when a consumer
 * imports its export name (aliases included) or namespaces the module, which is
 * treated as using every export. Resolution is conservative: every candidate of
 * an ambiguous specifier is marked used rather than risking a false positive.
 */
function collectUsedSymbols(
  sources: ReadonlyMap<string, string>,
  files: ReadonlySet<string>,
  aliases: readonly ImportAlias[],
  packages: readonly WorkspacePackage[],
  exportsByFile: ReadonlyMap<string, readonly ExportedDefinition[]>,
): Set<string> {
  const used = new Set<string>()

  const markNamed = (target: string, exportName: string): void => {
    for (const definition of exportsByFile.get(target) ?? []) {
      if (definition.exportName !== exportName) continue
      used.add(`${target}#${definition.localName}`)
    }
  }
  const markAll = (target: string): void => {
    for (const definition of exportsByFile.get(target) ?? []) used.add(`${target}#${definition.localName}`)
  }
  const forEachTarget = (importer: string, specifier: string, fn: (target: string) => void): void => {
    for (const target of resolveImportTargets(importer, specifier, files, aliases, packages)) fn(target)
  }

  for (const [importer, source] of sources) {
    // Comments are masked, string literals are not: the specifier is a string.
    const code = maskSource(source, false)
    for (const match of code.matchAll(/\bimport\s+(?:type\s+)?([^;]*?)\s+from\s*["']([^"']+)["']/g)) {
      const clause = parseImportClause(match[1] ?? "")
      const specifier = match[2] ?? ""
      forEachTarget(importer, specifier, (target) => {
        for (const name of clause.named) markNamed(target, name)
        for (const name of clause.defaults) markNamed(target, "default")
        if (clause.namespace) markAll(target)
      })
    }
    for (const match of code.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
      const names = parseNamedSpecifiers(match[1] ?? "")
      const specifier = match[2] ?? ""
      forEachTarget(importer, specifier, (target) => {
        for (const name of names) markNamed(target, name)
      })
    }
    for (const match of code.matchAll(/\bexport\s*\*\s*(?:as\s+[A-Za-z_$][\w$]*\s*)?from\s*["']([^"']+)["']/g)) {
      const specifier = match[1] ?? ""
      forEachTarget(importer, specifier, markAll)
    }
    for (const match of code.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      const specifier = match[1] ?? ""
      forEachTarget(importer, specifier, markAll)
    }
  }

  return used
}

/** Tarjan-free SCC via iterative Kosaraju: deterministic and stack-safe. */
function stronglyConnected(nodes: readonly string[], adjacency: ReadonlyMap<string, readonly string[]>): string[][] {
  const visited = new Set<string>()
  const order: string[] = []
  for (const start of nodes) {
    if (visited.has(start)) continue
    const stack: Array<{ node: string; index: number }> = [{ node: start, index: 0 }]
    visited.add(start)
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      if (!top) break
      const targets = adjacency.get(top.node) ?? []
      const next = targets[top.index]
      if (next !== undefined) {
        top.index += 1
        if (!visited.has(next)) {
          visited.add(next)
          stack.push({ node: next, index: 0 })
        }
      } else {
        order.push(top.node)
        stack.pop()
      }
    }
  }

  const reverse = new Map<string, string[]>()
  for (const [from, targets] of adjacency) {
    for (const to of targets) {
      const list = reverse.get(to)
      if (list) list.push(from)
      else reverse.set(to, [from])
    }
  }

  const seen = new Set<string>()
  const components: string[][] = []
  for (let i = order.length - 1; i >= 0; i--) {
    const start = order[i]
    if (!start || seen.has(start)) continue
    const component: string[] = []
    const stack = [start]
    seen.add(start)
    while (stack.length > 0) {
      const node = stack.pop()
      if (!node) continue
      component.push(node)
      for (const previous of reverse.get(node) ?? []) {
        if (seen.has(previous)) continue
        seen.add(previous)
        stack.push(previous)
      }
    }
    components.push(component.sort())
  }
  return components
}

/** A concrete cycle inside one SCC, for evidence. */
function cyclePath(start: string, members: ReadonlySet<string>, adjacency: ReadonlyMap<string, readonly string[]>): string[] {
  if ((adjacency.get(start) ?? []).includes(start)) return [start, start]
  const parents = new Map<string, string>()
  const seen = new Set([start])
  const queue = [start]
  while (queue.length > 0) {
    const node = queue.shift()
    if (!node) continue
    for (const target of adjacency.get(node) ?? []) {
      if (!members.has(target)) continue
      if (target === start) {
        const path = [start]
        const reversed: string[] = []
        let current = node
        while (current !== start) {
          reversed.push(current)
          current = parents.get(current) ?? start
        }
        path.push(...reversed.reverse(), start)
        return path
      }
      if (seen.has(target)) continue
      seen.add(target)
      parents.set(target, node)
      queue.push(target)
    }
  }
  return [start]
}

interface Cycle {
  members: string[]
  path: string[]
  /** A file importing itself; distinct from a meaningful multi-file cycle. */
  self: boolean
}

/** SCCs over exact import edges; a heuristic edge is not proof of a dependency. */
export function findImportCycles(imports: GraphSnapshot): Cycle[] {
  const nodes = imports.nodes.filter((node) => node.kind === "file").map((node) => node.id)
  const adjacency = new Map<string, string[]>()
  for (const edge of imports.edges) {
    if (edge.kind !== "import" || edge.confidence !== "exact") continue
    const list = adjacency.get(edge.from)
    if (list) {
      if (!list.includes(edge.to)) list.push(edge.to)
    } else {
      adjacency.set(edge.from, [edge.to])
    }
  }
  for (const list of adjacency.values()) list.sort()

  const cycles: Cycle[] = []
  for (const component of stronglyConnected([...nodes].sort(), adjacency)) {
    const members = new Set(component)
    const hasSelfLoop = component.some((node) => (adjacency.get(node) ?? []).includes(node))
    if (component.length < 2 && !hasSelfLoop) continue
    const first = component[0]
    if (!first) continue
    cycles.push({ members: component, path: cyclePath(first, members, adjacency), self: component.length === 1 })
  }
  return cycles
}

function detectImportCycles(imports: GraphSnapshot): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const cycle of findImportCycles(imports)) {
    const path = cycle.members[0]
    if (!path) continue
    findings.push(
      createFinding({
        language: GRAPH_LANGUAGE,
        ruleId: GRAPH_RULE_IDS.importCycles,
        ruleVersion: GRAPH_RULE_VERSION,
        severity: "error",
        confidence: "confirmed",
        detector: "deterministic",
        path,
        line: 1,
        symbol: cycle.members.join("|"),
        evidence: cycle.self
          ? [`self-import: ${path} imports itself`]
          : [
              `import cycle: ${cycle.path.join(" -> ")}`,
              `cycle members: ${cycle.members.join(", ")}`,
            ],
        repro: GRAPH_REPRO,
        message: cycle.self
          ? `self-import: ${path} imports itself`
          : `import cycle across ${cycle.members.length} file(s): ${cycle.path.join(" -> ")}`,
      }),
    )
  }
  return findings
}

function layerOf(file: string, rules: readonly LayerRule[]): string | null {
  const normalized = file.replace(/\\/g, "/")
  for (const rule of rules) if (rule.pattern.test(normalized)) return rule.layer
  return null
}

function detectLayerViolations(
  imports: GraphSnapshot,
  rules: readonly LayerRule[],
  findings: AuditFinding[],
): void {
  for (const edge of imports.edges) {
    if (edge.kind !== "import" || edge.confidence !== "exact") continue
    const fromLayer = layerOf(edge.from, rules)
    const toLayer = layerOf(edge.to, rules)
    if (fromLayer !== "UI" || (toLayer !== "Data" && toLayer !== "API")) continue
    findings.push(
      createFinding({
        language: GRAPH_LANGUAGE,
        ruleId: GRAPH_RULE_IDS.layerViolations,
        ruleVersion: GRAPH_RULE_VERSION,
        severity: "warning",
        confidence: "confirmed",
        detector: "deterministic",
        path: edge.from,
        line: 1,
        symbol: edge.to,
        evidence: [
          `from layer: ${fromLayer} (${edge.from})`,
          `to layer: ${toLayer} (${edge.to})`,
          `exact import edge: ${edge.from} -> ${edge.to}`,
        ],
        repro: GRAPH_REPRO,
        message: `UI layer imports ${toLayer} layer: ${edge.from} -> ${edge.to}`,
      }),
    )
  }
}

function detectDeadExports(input: {
  exportsByFile: ReadonlyMap<string, readonly ExportedDefinition[]>
  usedSymbols: ReadonlySet<string>
  incoming: ReadonlySet<string>
  entrypoints: readonly RegExp[]
  packageEntryFiles: ReadonlySet<string>
}): AuditFinding[] {
  // Reachability closure: a used namespace makes every member reachable
  // (`Namespace.member`), and a reachable namespace makes its nested
  // namespaces and their members reachable too. Seeding from exact imports and
  // call edges is not enough — the member itself is never imported by name.
  const used = new Set<string>()
  for (const [file, exports] of input.exportsByFile) {
    for (const exported of exports) {
      const symbolId = `${file}#${exported.localName}`
      if (input.usedSymbols.has(symbolId) || input.incoming.has(symbolId)) used.add(symbolId)
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const [file, exports] of input.exportsByFile) {
      const usedNamespaces = new Set<string>()
      for (const exported of exports) {
        if (used.has(`${file}#${exported.localName}`)) usedNamespaces.add(exported.localName)
      }
      for (const exported of exports) {
        const symbolId = `${file}#${exported.localName}`
        if (used.has(symbolId)) continue
        if (!(exported.namespaces ?? []).some((namespace) => usedNamespaces.has(namespace))) continue
        used.add(symbolId)
        changed = true
      }
    }
  }

  const findings: AuditFinding[] = []
  for (const [file, exports] of input.exportsByFile) {
    if (isEntrypoint(file, input.entrypoints) || input.packageEntryFiles.has(file)) continue
    for (const exported of exports) {
      const symbolId = `${file}#${exported.localName}`
      if (used.has(symbolId)) continue
      findings.push(
        createFinding({
          language: GRAPH_LANGUAGE,
          ruleId: GRAPH_RULE_IDS.deadExports,
          ruleVersion: GRAPH_RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file,
          line: exported.line,
          symbol: exported.localName,
          evidence: [
            `exported as \`${exported.exportName}\``,
            `no incoming import or call edge outside the entrypoint allowlist`,
          ],
          repro: GRAPH_REPRO,
          message: `export \`${exported.localName}\` has no consumer outside the entrypoint allowlist`,
        }),
      )
    }
  }
  return findings
}

const UNREACHABLE_KINDS: ReadonlySet<string> = new Set(["function", "async_function", "class", "decorated_class"])

function detectUnreachableSymbols(input: {
  snapshot: GraphSnapshot
  definitionsByFile: ReadonlyMap<string, readonly AstDefinition[]>
  exportsByFile: ReadonlyMap<string, readonly ExportedDefinition[]>
  entrypoints: readonly RegExp[]
}): AuditFinding[] {
  const adjacency = new Map<string, string[]>()
  for (const edge of input.snapshot.edges) {
    // A call proves a symbol is executed; a reference proves it is used as a
    // value (callback, prop, array member). Both are exact uses. Imports and
    // `contains` do not prove a symbol is reached.
    if (edge.kind !== "call" && edge.kind !== "reference") continue
    if (edge.confidence !== "exact") continue
    const list = adjacency.get(edge.from)
    if (list) list.push(edge.to)
    else adjacency.set(edge.from, [edge.to])
  }

  const roots: string[] = []
  for (const node of input.snapshot.nodes) {
    if (isEntrypoint(node.path, input.entrypoints)) roots.push(node.id)
  }
  for (const [file, exports] of input.exportsByFile) {
    if (exports.length === 0) continue
    // A module with exports is a reachability root even when the definition
    // query does not name the exported binding (e.g. TS `export const f = () =>`):
    // its module-scope calls are still production code.
    roots.push(file)
    for (const exported of exports) roots.push(`${file}#${exported.localName}`)
  }

  const reachable = new Set<string>()
  const queue = [...roots]
  while (queue.length > 0) {
    const node = queue.pop()
    if (!node || reachable.has(node)) continue
    reachable.add(node)
    for (const target of adjacency.get(node) ?? []) {
      if (!reachable.has(target)) queue.push(target)
    }
  }

  const findings: AuditFinding[] = []
  for (const [file, definitions] of input.definitionsByFile) {
    if (isEntrypoint(file, input.entrypoints)) continue
    const exported = new Set((input.exportsByFile.get(file) ?? []).map((definition) => definition.localName))
    const seen = new Set<string>()
    for (const definition of definitions) {
      if (!UNREACHABLE_KINDS.has(definition.kind)) continue
      if (exported.has(definition.name)) continue
      const symbolId = `${file}#${definition.name}`
      if (seen.has(symbolId) || reachable.has(symbolId)) continue
      seen.add(symbolId)
      findings.push(
        createFinding({
          language: GRAPH_LANGUAGE,
          ruleId: GRAPH_RULE_IDS.unreachableSymbols,
          ruleVersion: GRAPH_RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file,
          line: definition.line,
          symbol: definition.name,
          evidence: [
            `\`${definition.name}\` is a non-exported callable without an exact call edge from an entrypoint or export`,
            `heuristic call edges are not proof of reachability`,
          ],
          repro: GRAPH_REPRO,
          message: `symbol \`${definition.name}\` is unreachable from the entrypoints by exact call edges`,
        }),
      )
    }
  }
  return findings
}

function sortFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  return [...findings].sort(
    (a, b) =>
      a.ruleId.localeCompare(b.ruleId) ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      a.id.localeCompare(b.id),
  )
}

function readSources(root: string, files: readonly string[]): Map<string, string> {
  const sources = new Map<string, string>()
  for (const file of files) {
    if (!isStructuredPath(file)) continue
    try {
      sources.set(file, readFileSync(join(root, file), "utf-8"))
    } catch {
      // An unreadable file contributes no exports; the AST graph already
      // records it as a file node and the coverage report still lists it.
    }
  }
  return sources
}

function extensionWithDot(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot).toLowerCase()
}

/**
 * Run all four rules over a project root. Reads source files and the graph;
 * never mutates the repository. `durationMs` is measured around the whole run
 * so the caller can enforce the performance budget.
 */
export async function runGraphAudit(root: string, options: GraphAuditOptions = {}): Promise<GraphAuditResult> {
  const started = performance.now()
  const entrypoints = options.entrypointPatterns ?? DEFAULT_ENTRYPOINT_PATTERNS
  const layerRules = options.layerRules ?? DEFAULT_LAYER_RULES
  const aliases = options.importAliases ?? DEFAULT_IMPORT_ALIASES

  // The audit walker owns the scope (.nocowboy, fixtures and generated code
  // excluded); keep only the extensions the import/AST engines can read.
  const graphExtensions = new Set(SOURCE_EXTENSIONS)
  const files = listAuditSourceFiles(root).filter((file) => graphExtensions.has(extensionWithDot(file)))
  const imports = buildImportGraph(root, files)
  const definitionsByFile = new Map<string, readonly AstDefinition[]>()
  const snapshot = await buildAstGraph(root, {
    files,
    onDefinitions: (file, definitions) => definitionsByFile.set(file, definitions),
  })

  const sources = readSources(root, files)
  const workspacePackages = loadWorkspacePackages(root)
  const exportsByFile = new Map<string, readonly ExportedDefinition[]>()
  for (const [file, source] of sources) {
    exportsByFile.set(file, extractExports(source, definitionsByFile.get(file) ?? []))
  }
  const usedSymbols = collectUsedSymbols(sources, new Set(files), aliases, workspacePackages, exportsByFile)
  const packageEntryFiles = loadPackageEntryFiles(root, new Set(files))
  // `contains` edges target symbols too; only a call proves symbol use.
  const incoming = new Set(snapshot.edges.filter((edge) => edge.kind === "call").map((edge) => edge.to))
  const findings: AuditFinding[] = []

  findings.push(...detectImportCycles(imports))
  detectLayerViolations(imports, layerRules, findings)
  findings.push(
    ...detectDeadExports({ exportsByFile, usedSymbols, incoming, entrypoints, packageEntryFiles }),
  )
  findings.push(
    ...detectUnreachableSymbols({ snapshot, definitionsByFile, exportsByFile, entrypoints }),
  )

  const coverage = classifyLanguageCoverage(listAuditSourceFiles(root))
  const deduped = sortFindings(dedupeFindings(findings))
  const durationMs = performance.now() - started

  return {
    root,
    findings: deduped,
    coverage,
    capabilities: LANGUAGE_CAPABILITIES,
    snapshot,
    stats: {
      files: files.length,
      structuredFiles: coverage.supported.length,
      findings: deduped.length,
      durationMs,
    },
  }
}

/** Human-readable run summary for the CLI and tests to inspect. */
export function renderGraphAuditText(
  result: GraphAuditResult,
  comparison?: { newFindings: readonly AuditFinding[]; legacyFindings: readonly AuditFinding[]; fixed: readonly string[] },
): string {
  const lines = [
    `graph audit: ${result.stats.files} source file(s), ${result.stats.structuredFiles} with structured AST`,
    `duration: ${Math.round(result.stats.durationMs)}ms`,
    `findings: ${result.stats.findings}`,
    "",
    "language capability matrix",
    renderCapabilityMatrix(),
    "",
    "coverage",
    renderLanguageCoverage(result.coverage),
  ]
  if (comparison) {
    lines.push(
      "",
      `new findings: ${comparison.newFindings.length}`,
      `legacy findings (baseline): ${comparison.legacyFindings.length}`,
      `fixed baseline entries: ${comparison.fixed.length}`,
    )
    for (const finding of comparison.newFindings) {
      lines.push(`  ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
    }
  }
  return lines.join("\n")
}

