/**
 * Flat token streams from a real tree-sitter AST.
 *
 * The duplicate detector in `@nocowboy/opencode` needs the *shape* of a file,
 * not its names: a copy-paste block with renamed identifiers and changed
 * literals must compare equal, while a genuinely different structure must not.
 * This module exposes the raw tree as a deterministic pre-order token stream —
 * one token per syntax node, with its node type and source span, children
 * included. Normalization (identifier/literal classification) stays in the
 * detector, this module only reuses the parser cache.
 *
 * Runtime note (same as `ast.ts`): every web-tree-sitter parser must come from
 * the same module instance the language WASM was loaded into. Parsers are
 * therefore cached per extension and created through `loadRequiredLanguageParsers`.
 */

import * as fs from "fs/promises"
import * as path from "path"
import type { Node as NodeT, Parser as ParserT } from "web-tree-sitter"
import { loadRequiredLanguageParsers } from "./languageParser"

/** One syntax node in a pre-order walk of a parsed file. */
export interface AstToken {
  /** Tree-sitter node type, e.g. `identifier`, `binary_expression` or `+`. */
  type: string
  /** 1-based start line. */
  line: number
  /** 1-based end line. */
  endLine: number
  /** Whether the node has any children, so a leaf literal is distinguishable. */
  hasChildren: boolean
}

interface CachedParser {
  parser: ParserT
}

const parsersByExtension = new Map<string, Promise<CachedParser | null>>()

function parserForExtension(extension: string): Promise<CachedParser | null> {
  const cached = parsersByExtension.get(extension)
  if (cached) return cached
  const loading = loadRequiredLanguageParsers([`input.${extension}`])
    .then((parsers) => {
      const entry = parsers[extension]
      return entry ? { parser: entry.parser } : null
    })
    .catch(() => null)
  parsersByExtension.set(extension, loading)
  return loading
}

/**
 * Parse a source file into a pre-order AST token stream. An unsupported
 * extension, missing language WASM, unreadable file or parse failure yields
 * `[]` — the detector skips the file rather than throwing.
 */
export async function parseTokensForFile(filePath: string): Promise<AstToken[]> {
  const extension = path.extname(filePath).toLowerCase().slice(1)
  if (!extension) return []
  try {
    const cached = await parserForExtension(extension)
    if (!cached) return []
    const source = await fs.readFile(filePath, "utf8")
    const tree = cached.parser.parse(source)
    if (!tree) return []
    const tokens: AstToken[] = []
    const walk = (node: NodeT): void => {
      tokens.push({
        type: node.type,
        line: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
        hasChildren: node.childCount > 0,
      })
      for (let index = 0; index < node.childCount; index++) {
        const child = node.child(index)
        if (child) walk(child)
      }
    }
    // The file-root node (`program`, `module`, …) spans the whole file; keeping
    // it would anchor every match at line 1 and hide the real block start.
    for (let index = 0; index < tree.rootNode.childCount; index++) {
      const child = tree.rootNode.child(index)
      if (child) walk(child)
    }
    return tokens
  } catch {
    return []
  }
}
