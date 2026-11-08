/**
 * Shared matcher primitives.
 *
 * Every pack rule is a function over source text. These helpers keep the rules
 * deterministic and small: offset -> line, quoted-string aware bracket
 * scanning, and a regex iterator that reports the line and the matched snippet.
 */

import type { RuleMatch } from "./types"

function lineOffsets(source: string): number[] {
  const offsets = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) offsets.push(index + 1)
  }
  return offsets
}

/** 1-based line for a character offset. */
export function lineAt(offsets: readonly number[], index: number): number {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (offsets[mid] <= index) low = mid
    else high = mid - 1
  }
  return low + 1
}

/** First line of the snippet at `index`, trimmed, capped for evidence. */
export function snippetAt(source: string, index: number): string {
  const end = source.indexOf("\n", index)
  const line = source.slice(index, end === -1 ? source.length : end).trim()
  return line.slice(0, 160)
}

/** Iterate a regex over the whole source, yielding line + snippet matches. */
export function matchRegex(source: string, pattern: RegExp): RuleMatch[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const expression = new RegExp(pattern.source, flags)
  const offsets = lineOffsets(source)
  const matches: RuleMatch[] = []
  for (;;) {
    const match = expression.exec(source)
    if (!match) break
    const index = match.index
    if (match[0] === "") expression.lastIndex += 1
    matches.push({
      line: lineAt(offsets, index),
      evidence: snippetAt(source, index),
    })
  }
  return matches
}

/** Custom matcher over offsets; builds the same line/evidence pair. */
export function matchAt(source: string, index: number, detail?: (snippet: string) => string): RuleMatch {
  const snippet = snippetAt(source, index)
  return {
    line: lineAt(lineOffsets(source), index),
    evidence: detail ? detail(snippet) : snippet,
  }
}

/**
 * Index of the bracket matching `openIndex`, skipping quoted strings.
 * Returns -1 when the bracket is unbalanced.
 */
export function findBalanced(
  source: string,
  openIndex: number,
  open: "(" | "{" | "[",
  close: ")" | "}" | "]",
): number {
  let depth = 0
  let quote: string | undefined
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === "\\") {
        index += 1
        continue
      }
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/** All regex matches as absolute offsets, for callers that need context. */
export function scanRegex(source: string, pattern: RegExp): Array<{ index: number; text: string }> {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const expression = new RegExp(pattern.source, flags)
  const out: Array<{ index: number; text: string }> = []
  for (;;) {
    const match = expression.exec(source)
    if (!match) break
    out.push({ index: match.index, text: match[0] })
    if (match[0] === "") expression.lastIndex += 1
  }
  return out
}

/**
 * Mask every character that is not executable code: string/template literal
 * text, comments and regular-expression bodies become spaces (newlines are
 * preserved so line numbers stay exact). Delimiters stay visible.
 *
 * Why: the language rules read raw file text. A rule definition ships its
 * `bad` example as quoted strings, and tests ship their own quoted samples —
 * the scanner used to flag its own documentation. The mask removes exactly
 * those false positives while leaving executable code untouched.
 *
 * Interpolation inside a template literal (`${...}`) is code and stays visible.
 * `/` is disambiguated as a regex or division with the standard lexical
 * heuristic (a regex may start where an expression is expected), so a pattern
 * containing quotes (`/["']/`) cannot desynchronise the scanner.
 */
function maskNonCode(source: string): { masked: string; code: Uint8Array } {
  const chars = source.split("")
  const code = new Uint8Array(source.length)
  /** Lexer contexts: `code`, a `template` body, or `interp` inside `${...}`. */
  const stack: Array<{ kind: "code" | "template" | "interp"; braces: number }> = [{ kind: "code", braces: 0 }]
  const top = () => {
    const entry = stack[stack.length - 1]
    if (!entry) throw new Error("lexer context stack underflow")
    return entry
  }
  let index = 0
  /** Previous significant character; `\0` at the start. */
  let previous = "\0"
  /** Last identifier/keyword, used by the regex-vs-division heuristic. */
  let word = ""
  const KEYWORDS_BEFORE_EXPRESSION = new Set([
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await", "throw",
  ])
  const isWordChar = (char: string | undefined): boolean => char !== undefined && /[A-Za-z0-9_$]/.test(char)
  const regexAllowed = (): boolean => {
    if (KEYWORDS_BEFORE_EXPRESSION.has(word)) return true
    return previous === "\0" || "([{,;:=!&|?+-*%^~<>".includes(previous)
  }

  const blank = (from: number, to: number): void => {
    for (let at = from; at < to; at += 1) if (chars[at] !== "\n") chars[at] = " "
  }

  const scanString = (quote: string): void => {
    code[index] = 1
    let at = index + 1
    while (at < source.length) {
      if (source[at] === "\\") {
        blank(at, Math.min(at + 2, source.length))
        at += 2
        continue
      }
      if (source[at] === quote) {
        code[at] = 1
        at += 1
        break
      }
      // A raw newline cannot appear in a single/double-quoted string. Treat it
      // as the end of an unterminated literal so one apostrophe in JSX text
      // (`<p>don't</p>`) cannot mask executable code on the next line.
      if (source[at] === "\n") break
      blank(at, at + 1)
      at += 1
    }
    index = at
    previous = quote
    word = ""
  }

  const scanRegex = (): void => {
    let at = index + 1
    let inClass = false
    while (at < source.length) {
      const char = source[at]
      if (char === "\\") {
        at += 2
        continue
      }
      if (char === "\n") break
      if (char === "[") inClass = true
      else if (char === "]") inClass = false
      else if (char === "/" && !inClass) {
        at += 1
        break
      }
      at += 1
    }
    while (at < source.length && /[a-z]/i.test(source[at] ?? "")) at += 1
    blank(index + 1, Math.min(at, source.length))
    code[index] = 1
    index = at
    previous = "/"
    word = ""
  }

  while (index < source.length) {
    const context = top()
    const char = source[index]

    if (context.kind === "template") {
      if (char === "\\") {
        blank(index, Math.min(index + 2, source.length))
        index += 2
        continue
      }
      if (char === "`") {
        code[index] = 1
        stack.pop()
        previous = "`"
        word = ""
        index += 1
        continue
      }
      if (char === "$" && source[index + 1] === "{") {
        code[index] = 1
        code[index + 1] = 1
        stack.push({ kind: "interp", braces: 1 })
        previous = "{"
        word = ""
        index += 2
        continue
      }
      blank(index, index + 1)
      index += 1
      continue
    }

    // `code` and `interp` share the same token rules; `interp` only tracks braces.
    if (char === "/" && source[index + 1] === "/") {
      let end = source.indexOf("\n", index + 2)
      if (end === -1) end = source.length
      blank(index + 2, end)
      index = end
      continue
    }
    if (char === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2)
      const end = close === -1 ? source.length : close + 2
      blank(index + 2, close === -1 ? source.length : close)
      index = end
      continue
    }
    if (char === "/" && regexAllowed()) {
      scanRegex()
      continue
    }
    if (char === '"' || char === "'") {
      scanString(char)
      continue
    }
    if (char === "`") {
      code[index] = 1
      stack.push({ kind: "template", braces: 0 })
      previous = "`"
      word = ""
      index += 1
      continue
    }
    if (isWordChar(char)) {
      code[index] = 1
      let at = index + 1
      while (at < source.length && isWordChar(source[at])) {
        code[at] = 1
        at += 1
      }
      word = source.slice(index, at)
      previous = "w"
      index = at
      continue
    }
    if (!/\s/.test(char)) {
      previous = char
      word = ""
    }
    code[index] = 1
    if (context.kind === "interp") {
      if (char === "{") context.braces += 1
      if (char === "}") {
        context.braces -= 1
        if (context.braces === 0) stack.pop()
      }
    }
    index += 1
  }

  return { masked: chars.join(""), code }
}

/**
 * Per-character executable-code mask: `1` for code, `0` for comments, string
 * bodies and regular-expression bodies. Call-site adapters use it to reject a
 * match that merely appears inside a quoted string; `matchRegexInCode` is the
 * convenience wrapper when no match offset is needed.
 */
export function codeMask(source: string): Uint8Array {
  return maskNonCode(source).code
}

/**
 * `matchRegex` restricted to executable code: a match that starts inside a
 * string literal, a template literal, a comment or a regex body is not a
 * defect. The regex runs over the original text, so evidence is the real code.
 */
export function matchRegexInCode(source: string, pattern: RegExp): RuleMatch[] {
  const { code } = maskNonCode(source)
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const expression = new RegExp(pattern.source, flags)
  const offsets = lineOffsets(source)
  const matches: RuleMatch[] = []
  for (;;) {
    const match = expression.exec(source)
    if (!match) break
    const index = match.index
    if (match[0] === "") expression.lastIndex += 1
    if (!code[index]) continue
    matches.push({
      line: lineAt(offsets, index),
      evidence: snippetAt(source, index),
    })
  }
  return matches
}

/** True when the matched literal value is an obvious placeholder, not a secret. */
export function isPlaceholderLiteral(line: string): boolean {
  const match = line.match(/[:=]\s*["']([^"']*)["']/)
  if (!match) return false
  const value = (match[1] ?? "").trim().toLowerCase()
  if (value === "") return false
  return /^(?:anonymous|public|none|null|undefined|test|tests|dummy|fake|example|sample|changeme|placeholder|redacted|your[-_]?(?:key|token|secret)|x{3,}|\*{3,})$/.test(
    value,
  )
}
