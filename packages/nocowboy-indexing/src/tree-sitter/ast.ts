/**
 * Structured AST extraction — definitions and call edges from tree-sitter.
 *
 * `parseSourceCodeDefinitionsForFile` (this package) already proves tree-sitter
 * parsing works under bun, but it returns a human-readable text blob. Graph
 * consumers (the knowledge-graph engine in `@nocowboy/opencode`) need structure:
 * `{name, kind, line}[]` definitions and `from -> callee` call edges. This module
 * runs the *same* per-language definition queries and maps their captures to that
 * shape, plus a small call query for the same languages.
 *
 * Scope is TS/JS (and tsx) — the languages the acceptance criteria require. An
 * unsupported extension, a missing/unloadable language WASM, an unreadable file,
 * or a parse failure yields `[]`; this module never throws.
 *
 * Runtime note: web-tree-sitter ships separate ESM and CJS builds with independent
 * WASM module state. `languageParser` initializes the CJS build via `require`, so
 * the call `Query` must come from `require` too — importing the ESM build here
 * would construct a Query against an uninitialized module and throw.
 */

import * as fs from "fs/promises"
import * as path from "path"
import type { Language as LanguageT, Node as NodeT, Parser as ParserT, Query as QueryT } from "web-tree-sitter"
import { loadRequiredLanguageParsers } from "./languageParser"

/** A structured source definition: a named symbol and where it starts. */
export interface AstDefinition {
  name: string
  kind: string
  /** 1-based line of the definition. */
  line: number
}

/** A call edge: the enclosing definition (or module scope) calls `to`. */
export interface AstCallEdge {
  /** Nearest enclosing named definition, or `MODULE_SCOPE` at file top level. */
  from: string
  /** The called callee's simple name (identifier or member property). */
  to: string
  /** 1-based line of the call site. */
  line: number
}

/** `from` sentinel for a call not enclosed by any named definition. */
export const MODULE_SCOPE = "<module>"

const NAME_DEFINITION_PREFIX = "name.definition."
const DEFINITION_PREFIX = "definition."
const NAME_CAPTURE = "name"

/**
 * JSX query captures mark component *usage* (`@definition.jsx_element`), not a
 * declaration. Treating a usage as a definition fabricated a symbol in the
 * consuming file and stole call resolution from the imported component.
 */
const USAGE_ONLY_DEFINITION_KINDS = new Set([
  "jsx_element",
  "jsx_self_closing_element",
  "jsx_component",
  "member_component",
  "conditional_component",
])

/**
 * Call patterns shared by the TS/JS/TSX grammars: a plain callee (`foo()`) and a
 * member callee (`obj.foo()`). Both capture the callee as `@callee`.
 */
const CALL_QUERY = `(call_expression function: (identifier) @callee)
(call_expression function: (member_expression property: (property_identifier) @callee))`

/**
 * JSX elements are component calls: `<View />` renders `View`. The call query
 * cannot see them, which made every JSX-only component look unreachable to the
 * graph audit. These patterns are only built for the TSX/JSX grammars, which own
 * the `jsx_*` node types.
 */
const JSX_CALL_QUERY = `
(jsx_element open_tag: (jsx_opening_element name: (identifier) @callee))
(jsx_self_closing_element name: (identifier) @callee)
(jsx_element open_tag: (jsx_opening_element name: (member_expression property: (property_identifier)) @callee))
(jsx_self_closing_element name: (member_expression property: (property_identifier)) @callee)`

/**
 * Reference patterns: an identifier used as a value, not called. A function
 * passed as a callback (`onDirectoryChange: rememberDirectory`), rendered
 * through a prop (`<Router root={Shell}>`), returned, or forwarded is still
 * reachable. Capturing the declaration name itself is deliberately excluded —
 * these patterns only match value positions.
 */
const REFERENCE_QUERY = `(jsx_expression (identifier) @ref)
(pair value: (identifier) @ref)
(shorthand_property_identifier) @ref
(arguments (identifier) @ref)
(array (identifier) @ref)
(ternary_expression consequence: (identifier) @ref)
(ternary_expression alternative: (identifier) @ref)
(return_statement (identifier) @ref)
(variable_declarator value: (identifier) @ref)`

/** Grammars that understand the `jsx_*` node types. */
const JSX_EXTENSIONS = new Set(["tsx", "jsx"])

interface FileParser {
  parser: ParserT
  query: QueryT
  language: LanguageT
}

type QueryCtor = new (language: LanguageT, source: string) => QueryT

/** Construct a Query from the CJS build so it shares the Parser's WASM state. */
function queryConstructor(): QueryCtor {
  return (require("web-tree-sitter") as { Query: QueryCtor }).Query
}

/** Call/reference queries are read-only; build one per extension, not per file. */
const callQueryCache = new Map<string, QueryT>()
const referenceQueryCache = new Map<string, QueryT>()

function callQuery(ext: string, language: LanguageT): QueryT {
  const cached = callQueryCache.get(ext)
  if (cached) return cached
  const source = JSX_EXTENSIONS.has(ext) ? CALL_QUERY + JSX_CALL_QUERY : CALL_QUERY
  const query = new (queryConstructor())(language, source)
  callQueryCache.set(ext, query)
  return query
}

/**
 * Reference query for an extension. A grammar that rejects one of the patterns
 * (a non-JSX grammar asked for JSX attributes) falls back to the patterns it can
 * parse, so a missing node type never disables reference edges entirely.
 */
function referenceQuery(ext: string, language: LanguageT): QueryT {
  const cached = referenceQueryCache.get(ext)
  if (cached) return cached
  const Query = queryConstructor()
  let query: QueryT
  try {
    query = new Query(language, REFERENCE_QUERY)
  } catch {
    query = new Query(language, `(pair value: (identifier) @ref)
(shorthand_property_identifier) @ref
(arguments (identifier) @ref)
(array (identifier) @ref)
(return_statement (identifier) @ref)`)
  }
  referenceQueryCache.set(ext, query)
  return query
}

/**
 * Load the language parser for a file's extension. Returns `null` for an
 * unsupported extension or an unavailable WASM — callers treat that as no AST.
 */
async function loadFileParser(filePath: string): Promise<FileParser | null> {
  const ext = path.extname(filePath).toLowerCase().slice(1)
  if (!ext) return null
  try {
    const parsers = await loadRequiredLanguageParsers([filePath])
    const entry = parsers[ext]
    if (!entry || !entry.parser.language) return null
    return { parser: entry.parser, query: entry.query, language: entry.parser.language }
  } catch {
    // Unsupported language or missing/unloadable WASM: no structured AST.
    return null
  }
}

/**
 * Map definition-query captures to structured definitions and, alongside, record
 * which syntax node each name belongs to so a call site can find its enclosing
 * definition by walking ancestors. Two capture conventions are supported:
 *   - TS: `@name.definition.<kind>` carries the name; `@definition.<kind>` the node.
 *   - JS/TSX: `@name` carries the name next to a `@definition.<kind>` container.
 * A container with neither an explicit name nor a `name` field is skipped rather
 * than fabricating a definition.
 */
function extractDefinitions(
  root: NodeT,
  query: QueryT,
): { list: AstDefinition[]; byNodeId: Map<number, string> } {
  const list: AstDefinition[] = []
  const byNodeId = new Map<number, string>()
  const seen = new Set<string>()

  const emit = (name: string, kind: string, line: number): void => {
    if (!name) return
    const key = `${kind}|${name}|${line}`
    if (seen.has(key)) return
    seen.add(key)
    list.push({ name, kind, line })
  }

  for (const match of query.matches(root)) {
    let name: string | undefined
    let kind: string | undefined
    let line: number | undefined
    const containers: NodeT[] = []

    for (const capture of match.captures) {
      if (capture.name.startsWith(NAME_DEFINITION_PREFIX)) {
        name = capture.node.text
        kind = capture.name.slice(NAME_DEFINITION_PREFIX.length)
        line = capture.node.startPosition.row + 1
      } else if (capture.name.startsWith(DEFINITION_PREFIX)) {
        const containerKind = capture.name.slice(DEFINITION_PREFIX.length)
        if (USAGE_ONLY_DEFINITION_KINDS.has(containerKind)) continue
        containers.push(capture.node)
        kind ??= containerKind
        line ??= capture.node.startPosition.row + 1
      } else if (capture.name === NAME_CAPTURE) {
        name = capture.node.text
        line ??= capture.node.startPosition.row + 1
      }
    }

    if (name === undefined) {
      const container = containers[0]
      const field = container?.childForFieldName("name")?.text
      if (!container || !field || kind === undefined) continue
      name = field
      line ??= container.startPosition.row + 1
    }

    if (kind === undefined || line === undefined) continue
    emit(name, kind, line)
    for (const container of containers) byNodeId.set(container.id, name)
  }

  return { list, byNodeId }
}

function compareDefinitions(a: AstDefinition, b: AstDefinition): number {
  return a.line - b.line || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)
}

/**
 * Structured definitions for a TS/JS/TSX file, sorted by line. `[]` for anything
 * unsupported/unreadable/unparseable — never throws.
 */
export async function parseDefinitionsForFile(filePath: string): Promise<AstDefinition[]> {
  try {
    const source = await fs.readFile(filePath, "utf8")
    const parsed = await loadFileParser(filePath)
    if (!parsed) return []
    const tree = parsed.parser.parse(source)
    if (!tree) return []
    try {
      return extractDefinitions(tree.rootNode, parsed.query).list.sort(compareDefinitions)
    } finally {
      // Tree-sitter trees hold WASM memory; leaking one per file exhausts the
      // heap and silently turns later parses into empty results.
      tree.delete()
    }
  } catch {
    return []
  }
}

/** Walk ancestors from a call site to the nearest mapped named definition. */
function enclosingDefinition(node: NodeT, byNodeId: Map<number, string>): string {
  let current = node.parent
  while (current) {
    const name = byNodeId.get(current.id)
    if (name) return name
    current = current.parent
  }
  return MODULE_SCOPE
}

/**
 * Usage edges for a TS/JS/TSX file: which enclosing definition uses which name,
 * in source order. `[]` for anything unsupported/unreadable/unparseable — never
 * throws.
 */
async function parseUsageEdgesForFile(
  filePath: string,
  kind: "call" | "reference",
): Promise<AstCallEdge[]> {
  try {
    const source = await fs.readFile(filePath, "utf8")
    const parsed = await loadFileParser(filePath)
    if (!parsed) return []
    const tree = parsed.parser.parse(source)
    if (!tree) return []
    try {
      const { byNodeId } = extractDefinitions(tree.rootNode, parsed.query)
      const ext = path.extname(filePath).toLowerCase().slice(1)
      const query = kind === "call" ? callQuery(ext, parsed.language) : referenceQuery(ext, parsed.language)
      const edges: AstCallEdge[] = []
      for (const capture of query.captures(tree.rootNode)) {
        const callee = capture.node.text
        if (!callee) continue
        edges.push({
          from: enclosingDefinition(capture.node, byNodeId),
          to: callee,
          line: capture.node.startPosition.row + 1,
        })
      }
      return edges
    } finally {
      tree.delete()
    }
  } catch {
    return []
  }
}

/**
 * Call edges for a TS/JS/TSX file. JSX elements count as calls: rendering a
 * component is invoking it.
 */
export function parseCallEdgesForFile(filePath: string): Promise<AstCallEdge[]> {
  return parseUsageEdgesForFile(filePath, "call")
}

/**
 * Reference edges for a TS/JS/TSX file: identifiers used as values (callbacks,
 * props, array members, return values). A referenced function is reachable even
 * when it is never written with `()`.
 */
export function parseReferenceEdgesForFile(filePath: string): Promise<AstCallEdge[]> {
  return parseUsageEdgesForFile(filePath, "reference")
}
