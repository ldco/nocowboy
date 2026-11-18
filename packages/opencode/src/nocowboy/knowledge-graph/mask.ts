// Source masking shared by the graph audit and the import snapshot: comments
// and non-specifier string literals are blanked, offsets are preserved.

import { VALUE_END, blockCommentEnd, isWhitespace, lineCommentEnd, regexEnd, skipQuoted } from "./mask-scan"
import { templateEnd } from "./mask-template"

/**
 * True when the string literal at `start` is an import specifier: the nearest
 * significant token before it is `from`, `import`, `require` or the `(` of an
 * `import(...)`/`require(...)` call. Everything else is prose.
 */
function isSpecifierString(source: string[], start: number): boolean {
  let index = start - 1
  while (index >= 0 && isWhitespace(source[index])) index--
  if (index < 0) return false
  if (source[index] === "(") return true
  const end = index
  while (index >= 0 && /[A-Za-z_$]/.test(source[index] ?? "")) index--
  const token = source.slice(index + 1, end + 1).join("")
  return token === "from" || token === "import" || token === "require"
}

/** Blank `out[from … to)` while keeping every line break. */
function blankRange(out: string[], from: number, to: number): void {
  for (let index = from; index < to; index++) if (out[index] !== "\n") out[index] = " "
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
/**
 * Blank one string literal unless it is a retained import specifier.
 * A string is code only where it carries one: `from "./x"`, `import "./x"`,
 * `require("./x")` (the `(` before the call). Any other literal is text, and
 * text like `` `export * as X from "."` `` in a message must not become an edge.
 */
function maskString(out: string[], source: string, start: number, maskStrings: boolean): number {
  const end = skipQuoted(source, start)
  if (maskStrings || !isSpecifierString(out, start)) blankRange(out, start, end)
  return end
}

export function maskSource(source: string, maskStrings: boolean): string {
  const out = source.split("")
  let lastSignificant = ""
  let index = 0
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === "/" && next === "/") {
      const start = index
      index = lineCommentEnd(source, index)
      blankRange(out, start, index)
      continue
    }
    if (char === "/" && next === "*") {
      const start = index
      index = blockCommentEnd(source, index)
      blankRange(out, start, index)
      continue
    }
    if (char === "/" && !VALUE_END.test(lastSignificant)) {
      const start = index
      index = regexEnd(source, index)
      if (maskStrings) blankRange(out, start, index)
      lastSignificant = "x"
      continue
    }
    if (char === "`") {
      const start = index
      index = templateEnd(source, index)
      blankRange(out, start, index)
      lastSignificant = "x"
      continue
    }
    if (char === '"' || char === "'") {
      index = maskString(out, source, index, maskStrings)
      lastSignificant = "x"
      continue
    }
    if (!isWhitespace(char)) lastSignificant = char ?? ""
    index += 1
  }
  return out.join("")
}
