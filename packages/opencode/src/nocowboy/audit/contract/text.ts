/**
 * Source-text primitives for the contract-drift adapters.
 *
 * Contract drift is proven from source text, not from the TypeScript type
 * checker: the audit must read repositories that have no build step, and it
 * must run on Python, Go and manifest files as well as TypeScript. The
 * primitives here are deliberately small and deterministic — balanced-region
 * extraction, top-level splitting, line lookup — so every adapter shares one
 * quoting/comment model instead of each rolling its own regex.
 *
 * A scan is a structural approximation, never an execution. Adapters therefore
 * separate two states: a proven fact (an identifier is present) and an
 * unresolved reference (the source is dynamic); unresolved references are
 * reported as coverage, never as a finding.
 */

/** 1-based line of a character offset. */
export function lineAt(source: string, index: number): number {
  let line = 1
  const end = Math.min(Math.max(index, 0), source.length)
  for (let i = 0; i < end; i++) if (source.charCodeAt(i) === 10) line++
  return line
}

interface ScanOptions {
  /** Single-character delimiters, e.g. `(` / `)`. */
  open: string
  close: string
}

/**
 * The balanced region starting at `openIndex`, delimiters included.
 *
 * Quoting and comments are honoured so a delimiter inside a string or a
 * comment cannot close the region early. Template literals are skipped as a
 * unit; an interpolation containing the delimiter is not supported, which is
 * why adapters never rely on template-literal call arguments.
 */
export function balancedRegion(source: string, openIndex: number, options: ScanOptions): string | undefined {
  const { open, close } = options
  let depth = 0
  let quote: string | null = null
  let lineComment = false
  let blockComment = false
  for (let i = openIndex; i < source.length; i++) {
    const ch = source.charAt(i)
    const next = source.charAt(i + 1)
    if (lineComment) {
      if (ch === "\n") lineComment = false
      continue
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false
        i++
      }
      continue
    }
    if (quote) {
      if (ch === "\\") {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "/" && next === "/") {
      lineComment = true
      i++
      continue
    }
    if (ch === "/" && next === "*") {
      blockComment = true
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return source.slice(openIndex, i + 1)
    }
  }
  return undefined
}

// Angle brackets are deliberately absent: `<` is both a generic delimiter
// and a comparison operator, so treating it as a bracket would mis-split
// arguments containing comparisons. Only the unambiguous brackets nest.
const OPENERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" }

/**
 * Split a delimiter-free argument list on top-level commas.
 *
 * Brackets, braces, parentheses and strings are respected; a comma inside any
 * of them is not a separator.
 */
export function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i)
    if (quote) {
      if (ch === "\\") {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      continue
    }
    if (ch in OPENERS) depth++
    else if (ch === ")" || ch === "]" || ch === "}") depth--
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

/** The full dotted identifier chain at the start of `text`, or `undefined`. */
export function identifierChain(text: string): string | undefined {
  const match = text.trim().match(/^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*/)
  if (!match) return undefined
  return match[0].replace(/\s+/g, "")
}

/** Value of a string literal that contains no interpolation, or `undefined`. */
export function stringLiteral(text: string): string | undefined {
  const trimmed = text.trim()
  const match = trimmed.match(/^(["'`])([^"'`\\]*)\1$/)
  return match?.[2]
}

/** Last identifier of a dotted chain: `Session.Event.Idle` -> `Idle`. */
export function chainTail(chain: string): string {
  const parts = chain.split(".")
  return parts[parts.length - 1] ?? chain
}

/**
 * The identifier assigned by the construct that starts at `index`:
 * `const Idle = <construct>` and `Idle: <construct>` both yield `Idle`.
 */
export function precedingSymbol(source: string, index: number): string | undefined {
  const before = source.slice(Math.max(0, index - 240), index)
  const match = before.match(/([A-Za-z_$][\w$]*)\s*[:=]\s*$/)
  return match?.[1]
}

/** Keys declared at the top level of an object literal opened at `openIndex`. */
export function objectTopLevelKeys(source: string, openIndex: number): string[] {
  const region = balancedRegion(source, openIndex, { open: "{", close: "}" })
  if (!region) return []
  const keys: string[] = []
  for (const segment of splitTopLevel(region.slice(1, -1))) {
    if (segment.startsWith("...")) continue
    const match = segment.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*:/)
    if (match?.[1]) keys.push(match[1])
  }
  return keys
}

/** String-valued entries of an object literal opened at `openIndex`. */
export function objectTopLevelStrings(source: string, openIndex: number): Array<[string, string]> {
  const region = balancedRegion(source, openIndex, { open: "{", close: "}" })
  if (!region) return []
  const entries: Array<[string, string]> = []
  for (const segment of splitTopLevel(region.slice(1, -1))) {
    const match = segment.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*:\s*(["'])([^"']*)\2\s*$/)
    if (match?.[1] && match[3] !== undefined) entries.push([match[1], match[3]])
  }
  return entries
}

/**
 * A per-character map of source positions that are real code.
 *
 * `1` marks code, `0` marks a comment or a string/template literal. Call-site
 * detectors check the match offset against the mask so quoted documentation
 * (`Tool.define(SOME_ID, …)` in a comment) and template text that mentions an
 * API cannot be mistaken for a registration. Argument parsing still reads the
 * raw source: the literal inside a call is a string, but the call itself is
 * code.
 */
export function buildCodeMask(source: string, style: "c" | "hash"): Uint8Array {
  const mask = new Uint8Array(source.length).fill(1)
  const blank = (from: number, to: number): void => {
    for (let i = from; i < to && i < mask.length; i++) if (source.charCodeAt(i) !== 10) mask[i] = 0
  }
  let i = 0
  while (i < source.length) {
    const ch = source.charAt(i)
    const next = source.charAt(i + 1)
    if (style === "c" && ch === "/" && next === "/") {
      let end = i
      while (end < source.length && source.charCodeAt(end) !== 10) end++
      blank(i, end)
      i = end
      continue
    }
    if (style === "c" && ch === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2)
      const end = close === -1 ? source.length : close + 2
      blank(i, end)
      i = end
      continue
    }
    if (style === "hash" && ch === "#") {
      let end = i
      while (end < source.length && source.charCodeAt(end) !== 10) end++
      blank(i, end)
      i = end
      continue
    }
    if (ch === '"' || ch === "'" || (style === "c" && ch === "`")) {
      const quote = ch
      const triple = style === "hash" && source.slice(i, i + 3) === quote.repeat(3)
      const closing = triple ? quote.repeat(3) : quote
      let end = i + closing.length
      while (end < source.length) {
        if (source.charAt(end) === "\\" && !triple) {
          end += 2
          continue
        }
        if (source.startsWith(closing, end)) {
          end += closing.length
          break
        }
        end++
      }
      blank(i, end)
      i = end
      continue
    }
    i++
  }
  return mask
}

/** True when the character at `index` is real code (not a comment or string). */
export function isCode(mask: Uint8Array, index: number): boolean {
  return mask[index] === 1
}

/**
 * The open-parenthesis offset of a call whose name ended at `nameEnd`.
 *
 * Type arguments are skipped (`Tool.define<Params, Meta>(`), including generic
 * lists that span lines; an arrow function type (`=>`) does not close the
 * angle-bracket nesting.
 */
export function callOpenIndex(source: string, nameEnd: number): number | undefined {
  let i = nameEnd
  while (i < source.length && /\s/.test(source.charAt(i))) i++
  if (source.charAt(i) === "<") {
    const end = skipTypeArguments(source, i)
    if (end === -1) return undefined
    i = end
  }
  while (i < source.length && /\s/.test(source.charAt(i))) i++
  return source.charAt(i) === "(" ? i : undefined
}

function skipTypeArguments(source: string, start: number): number {
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < source.length; i++) {
    const ch = source.charAt(i)
    if (quote) {
      if (ch === "\\") {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      continue
    }
    if (ch === "<") {
      depth++
      continue
    }
    if (ch !== ">") continue
    // `=>` is an arrow type, not the end of the type-argument list.
    if (source.charAt(i - 1) === "=") continue
    depth--
    if (depth === 0) return i + 1
  }
  return -1
}
