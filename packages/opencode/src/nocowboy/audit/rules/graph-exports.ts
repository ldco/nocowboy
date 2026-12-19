/**
 * Export extraction for the knowledge-graph audit.
 *
 * Direct declarations, `export { … }` lists and exported namespaces are folded
 * into the same `ExportedDefinition` record; `graph.ts` reuses the line and
 * specifier helpers for its self-reference analysis.
 */

import type { AstDefinition } from "@nocowboy/indexing"
import { maskSource } from "../../knowledge-graph/mask"

export interface ExportedDefinition {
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
export function lineAt(source: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < source.length; i++) if (source.charCodeAt(i) === 10) line++
  return line
}

const EXPORT_DECLARATION =
  /\bexport\s+(?:(default)\s+)?(?:(?:declare|abstract)\s+)*(?:async\s+)?(?:function\s*\*?|class|const\s+enum|const|let|var|interface|type|enum|namespace|module)\s+([A-Za-z_$][\w$]*)/g

export function parseNamedSpecifiers(list: string): string[] {
  const names: string[] = []
  for (const raw of list.split(",")) {
    const part = raw.trim().replace(/^type\s+/, "")
    if (!part) continue
    const original = part.split(/\s+as\s+/)[0]?.trim()
    if (original && /^[A-Za-z_$][\w$]*$/.test(original)) names.push(original)
  }
  return names
}

type NamespaceChain = (offset: number) => string[] | undefined
type AddExport = (localName: string, exportName: string, line: number, isDefault: boolean, namespaces?: string[]) => void

/**
 * Enclosing exported namespaces of an offset, outermost first. A declaration
 * inside a non-exported namespace is not a module export at all, so it is
 * skipped by the caller.
 */
function createNamespaceChain(blocks: readonly NamespaceBlock[]): NamespaceChain {
  return (offset) => {
    const enclosing = blocks.filter((block) => offset >= block.start && offset < block.end)
    if (enclosing.some((block) => !block.exported)) return undefined
    return enclosing.sort((left, right) => left.start - right.start).map((block) => block.name)
  }
}

function createExportAdder(found: Map<string, ExportedDefinition>): AddExport {
  return (localName, exportName, line, isDefault, namespaces) => {
    const key = `${localName}\u0000${exportName}`
    if (found.has(key)) return
    found.set(key, {
      localName,
      exportName,
      line,
      isDefault,
      ...(namespaces && namespaces.length > 0 ? { namespaces } : {}),
    })
  }
}

function collectExportedDeclarations(
  source: string,
  code: string,
  chain: NamespaceChain,
  add: AddExport,
): void {
  for (const match of code.matchAll(EXPORT_DECLARATION)) {
    const name = match[2]
    if (!name || name === "enum") continue
    const namespaces = chain(match.index ?? 0)
    if (namespaces === undefined) continue
    const isDefault = match[1] === "default"
    add(name, isDefault ? "default" : name, lineAt(source, match.index ?? 0), isDefault, namespaces)
  }
}

const REEXPORT_ONLY = /\bexport\s+(?:type\s+)?\{([^}]*)\}(?!\s*from\b)/g

function collectNamedReexports(
  source: string,
  code: string,
  defined: ReadonlySet<string>,
  chain: NamespaceChain,
  add: AddExport,
): void {
  for (const match of code.matchAll(REEXPORT_ONLY)) {
    const namespaces = chain(match.index ?? 0)
    if (namespaces === undefined) continue
    const line = lineAt(source, match.index ?? 0)
    for (const localName of parseNamedSpecifiers(match[1] ?? "")) {
      if (!defined.has(localName)) continue
      add(localName, localName, line, false, namespaces)
    }
  }
}

/**
 * Exported definitions of a file. Direct declarations are exports even when the
 * definition query does not capture their kind (TS does not capture plain
 * `const`); a named `export { … }` list only counts when the local name really
 * has a definition, so re-exporting an imported binding is not mistaken for a
 * declared symbol.
 */
export function extractExports(source: string, definitions: readonly AstDefinition[]): ExportedDefinition[] {
  const defined = new Set(definitions.map((definition) => definition.name))
  const found = new Map<string, ExportedDefinition>()
  const code = maskSource(source, true)
  const chain = createNamespaceChain(namespaceBlocks(code))
  const add = createExportAdder(found)
  collectExportedDeclarations(source, code, chain, add)
  collectNamedReexports(source, code, defined, chain, add)
  return [...found.values()].sort((a, b) => a.line - b.line || a.localName.localeCompare(b.localName))
}
