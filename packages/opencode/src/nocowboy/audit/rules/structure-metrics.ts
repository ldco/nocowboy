/**
 * Function metrics over a tree-sitter token stream.
 *
 * `AstToken` carries a node type and a source span but no name; `AstDefinition`
 * carries the name and start line but no span. Combining the two yields, for
 * every named function the AST knows, its line span and cyclomatic complexity.
 *
 * Complexity is 1 + decision points inside the function. A decision point is
 * attributed to the innermost enclosing function, so a nested closure does not
 * inflate its parent. Only node types the TS/JS grammar defines are listed; a
 * language without that grammar contributes no function metrics.
 *
 * Pure: tokens and definitions are inputs.
 */

import type { AstDefinition, AstToken } from "@nocowboy/indexing"

export interface FunctionMetric {
  name: string
  kind: string
  /** 1-based line of the definition name (the report anchor). */
  line: number
  endLine: number
  lines: number
  complexity: number
}

const FUNCTION_NODE_TYPES: ReadonlySet<string> = new Set([
  "function_declaration",
  "function_signature",
  "generator_function_declaration",
  "method_definition",
  "method_signature",
  "abstract_method_signature",
  "arrow_function",
  "function_expression",
  "generator_function",
])
const FUNCTION_KINDS: ReadonlySet<string> = new Set([
  "function",
  "async_function",
  "method",
  "constructor",
  "accessor",
  "async_arrow",
])
const DECISION_NODE_TYPES: ReadonlySet<string> = new Set([
  "if_statement",
  "for_statement",
  "for_in_statement",
  "while_statement",
  "do_statement",
  "switch_case",
  "catch_clause",
  "ternary_expression",
  "&&",
  "||",
  "??",
])

/** Decision points per function token, attributed to the innermost function. */
function complexities(tokens: readonly AstToken[]): Map<number, number> {
  const result = new Map<number, number>()
  const open: number[] = []
  tokens.forEach((token, index) => {
    // Pre-order tokens: a span that is not inside the open function closes it.
    while (open.length > 0) {
      const top = tokens[open[open.length - 1] ?? -1]
      if (!top) break
      if (token.line >= top.line && token.endLine <= top.endLine) break
      open.pop()
    }
    if (FUNCTION_NODE_TYPES.has(token.type)) {
      open.push(index)
      result.set(index, 1)
      return
    }
    if (!DECISION_NODE_TYPES.has(token.type)) return
    const owner = open[open.length - 1]
    if (owner !== undefined) result.set(owner, (result.get(owner) ?? 1) + 1)
  })
  return result
}

interface Span {
  token: AstToken
  index: number
}

function innermost(spans: readonly Span[]): Span | undefined {
  return [...spans].sort(
    (a, b) => a.token.endLine - a.token.line - (b.token.endLine - b.token.line) || a.token.line - b.token.line,
  )[0]
}

/**
 * The function span a definition belongs to. The definition line is usually the
 * span start; a declaration whose body starts on the next line (`const f =\n
 * () => …`) is matched within two lines. A missing span means the AST cannot
 * prove it, so the definition is skipped rather than measured wrongly.
 */
function matchSpan(line: number, spans: readonly Span[]): Span | undefined {
  const containing = spans.filter(({ token }) => token.line <= line && line <= token.endLine)
  if (containing.length > 0) return innermost(containing)
  const nearby = spans.filter(({ token }) => line < token.line && token.line <= line + 2)
  return innermost(nearby)
}

/** Function spans and complexity for named functions; sorted by line then name. */
export function measureFunctions(
  tokens: readonly AstToken[],
  definitions: readonly AstDefinition[],
): FunctionMetric[] {
  const spans = tokens.map((token, index) => ({ token, index })).filter(({ token }) => FUNCTION_NODE_TYPES.has(token.type))
  const complexity = complexities(tokens)
  const seen = new Set<string>()
  const metrics: FunctionMetric[] = []
  for (const definition of definitions) {
    if (!FUNCTION_KINDS.has(definition.kind)) continue
    const match = matchSpan(definition.line, spans)
    if (!match) continue
    // A constructor is captured as both a method and a constructor; one span.
    const key = `${match.token.line}:${match.token.endLine}:${definition.name}`
    if (seen.has(key)) continue
    seen.add(key)
    metrics.push({
      name: definition.name,
      kind: definition.kind,
      line: definition.line,
      endLine: match.token.endLine,
      lines: match.token.endLine - match.token.line + 1,
      complexity: complexity.get(match.index) ?? 1,
    })
  }
  return metrics.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind))
}
