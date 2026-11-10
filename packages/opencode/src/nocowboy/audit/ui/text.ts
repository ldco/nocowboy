/**
 * Small text primitives for the UI/UX domain.
 *
 * The domain reads markup and stylesheets as text. These helpers keep that
 * reading structural enough to be trustworthy:
 *
 *   - `findTags` walks a tag to its real `>` while tracking quotes and `{}`
 *     expressions, so `onClick={() => a > b}` does not truncate a JSX tag;
 *   - `parseAttributes` reads both `name="value"` and `name={expression}` and
 *     reports a spread, because a spread means the attribute may come from a
 *     parent and the rule must not claim it is missing;
 *   - `lineOf` gives every finding a `path:line` anchor.
 *
 * Pure: no filesystem, no engine.
 */

export interface UiFile {
  /** Repository-relative path with forward slashes. */
  path: string
  source: string
}

export interface UiTag {
  name: string
  /** Lowercased tag name. */
  lower: string
  /** Character offset of the `<`. */
  index: number
  line: number
  /** Full tag text, from `<` through `>`. */
  text: string
  /** Offset just after the opening tag. */
  contentStart: number
  selfClosing: boolean
}

export interface ParsedTag {
  /** Attribute values by lowercased name; braces are stripped from `{...}` values. */
  attrs: Map<string, string>
  /** True when the tag spreads props (`{...rest}`), so a missing attribute is not provable. */
  spread: boolean
}

const MARKUP_EXTENSIONS: ReadonlySet<string> = new Set(["tsx", "jsx", "vue", "svelte", "astro"])
const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set(["html", "htm"])
const STYLE_EXTENSIONS: ReadonlySet<string> = new Set(["css", "scss", "sass", "less"])

export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

export function extensionOf(path: string): string {
  const normalized = normalizePath(path)
  const base = normalized.slice(normalized.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
}

export function baseName(path: string): string {
  return normalizePath(path).slice(normalizePath(path).lastIndexOf("/") + 1)
}

export function isMarkupPath(path: string): boolean {
  const extension = extensionOf(path)
  return MARKUP_EXTENSIONS.has(extension) || DOCUMENT_EXTENSIONS.has(extension)
}

export function isStylePath(path: string): boolean {
  return STYLE_EXTENSIONS.has(extensionOf(path))
}

export function isDocumentPath(path: string): boolean {
  return DOCUMENT_EXTENSIONS.has(extensionOf(path))
}

export function isManifestPath(path: string): boolean {
  const base = baseName(path).toLowerCase()
  return base.endsWith(".webmanifest") || base === "manifest.json"
}

export function lineOf(source: string, index: number): number {
  const clamped = Math.max(0, Math.min(index, source.length))
  let line = 1
  for (let cursor = 0; cursor < clamped; cursor++) {
    if (source.charCodeAt(cursor) === 10) line++
  }
  return line
}

interface TextMatch {
  index: number
  line: number
  text: string
}

/** Global regex matches with a 1-based line for each. */
export function findAll(source: string, pattern: RegExp): TextMatch[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const expression = new RegExp(pattern.source, flags)
  const out: TextMatch[] = []
  let match: RegExpExecArray | null
  while ((match = expression.exec(source)) !== null) {
    if (match[0].length === 0) {
      expression.lastIndex += 1
      continue
    }
    out.push({ index: match.index, line: lineOf(source, match.index), text: match[0] })
  }
  return out
}

const TAG_NAME = /[A-Za-z][A-Za-z0-9:._-]*/y

/**
 * A comment region of a markup source.
 *
 * `start` is the offset of the opening marker, `end` is just past the closing
 * marker (or the end of the source when the comment is unterminated). Neither
 * HTML nor JSX comments nest, so the first terminator closes the region.
 */
export interface CommentSpan {
  start: number
  end: number
  /** False when the source ends inside the comment. */
  closed: boolean
}

const COMMENT_OPEN = /<!--|\/\*/g

/** End offset of an HTML comment: just past `-->`. */
function htmlCommentEnd(source: string, from: number): number | undefined {
  const close = source.indexOf("-->", from)
  return close === -1 ? undefined : close + 3
}

/**
 * End offset of a block comment: the first closing marker. This is the CSS
 * comment and, in a TSX/Svelte/Astro file, the JSX comment expression
 * (`{/* ... *\/}`, whitespace before the closing brace allowed).
 */
function blockCommentEnd(source: string, from: number): number | undefined {
  const close = source.indexOf("*/", from)
  return close === -1 ? undefined : close + 2
}

/**
 * Comment regions of a source: HTML comments (`<!-- ... -->`) and block
 * comments (`/* ... *\/`), which cover CSS comments and JSX comment
 * expressions alike. The domain reads text, not a DOM or a CSS engine, so a
 * commented-out block must not produce a live finding.
 *
 * Neither dialect nests: the first terminator closes the region. An
 * unterminated comment runs to the end of the source and is reported with
 * `closed: false`; the scanners stop there and the runner names the file as an
 * unchecked zone, so the discarded tail is never silently treated as clean.
 *
 * Known limitation: an opening marker inside a string literal is read as a
 * comment, which can hide real code after it. The scan is lexical; a real
 * parser for every dialect is out of scope for this domain.
 */
export function commentSpans(source: string): CommentSpan[] {
  const spans: CommentSpan[] = []
  COMMENT_OPEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMMENT_OPEN.exec(source)) !== null) {
    const start = match.index
    const from = start + match[0].length
    const end = match[0] === "<!--" ? htmlCommentEnd(source, from) : blockCommentEnd(source, from)
    if (end === undefined) {
      spans.push({ start, end: source.length, closed: false })
      return spans
    }
    spans.push({ start, end, closed: true })
    COMMENT_OPEN.lastIndex = end
  }
  return spans
}

/**
 * Offset of the first non-whitespace character in `text`, shifted by `offset`.
 * A masked comment region is whitespace, so a `selector { ... }` match can
 * start inside the blanked part; the selector itself starts at the first
 * content character, and that is where the `path:line` evidence belongs.
 */
export function contentOffset(text: string, offset: number): number {
  const found = /\S/.exec(text)
  return offset + (found?.index ?? 0)
}

/** The region of an unterminated comment, when the source ends inside one. */
export function unterminatedComment(source: string): CommentSpan | undefined {
  return commentSpans(source).find((span) => !span.closed)
}

/**
 * Blank every comment region with spaces, one character per character, so the
 * masked text has the same length and the same newlines as the original. A
 * raw-regex reader then cannot match inside a comment, and `lineOf` and column
 * arithmetic on the masked text still name the real line of the original file.
 *
 * An unterminated comment blanks the rest of the file. That is deliberate: the
 * caller reports the file as an unchecked zone (see `unterminatedComment`), so
 * a silent clean is impossible.
 */
export function maskComments(source: string): string {
  const spans = commentSpans(source)
  if (spans.length === 0) return source
  const chars = source.split("")
  for (const span of spans) {
    for (let index = span.start; index < span.end; index++) {
      if (chars[index] === "\n") continue
      chars[index] = " "
    }
  }
  return chars.join("")
}

/** Files of one kind with their comment regions blanked, ready for a lexical reader. */
export function masked(files: readonly UiFile[]): UiFile[] {
  return files.map((file) => ({ path: file.path, source: maskComments(file.source) }))
}

/**
 * Find opening tags. `names` is a lowercase allow-list; a tag that is not a
 * markup tag (a generic `<T>` type parameter) is filtered by the require-name
 * check when `names` is supplied.
 */
export function findTags(source: string, names?: ReadonlySet<string>): UiTag[] {
  const out: UiTag[] = []
  const spans = commentSpans(source)
  let span = 0
  let cursor = 0
  while (cursor < source.length) {
    const index = source.indexOf("<", cursor)
    if (index === -1) break
    while (span < spans.length && (spans[span]?.end ?? 0) <= index) span++
    const current = spans[span]
    if (current && index >= current.start && index < current.end) {
      cursor = current.end
      continue
    }
    const next = source[index + 1]
    if (next === "/" || next === "!" || next === "?" || next === undefined) {
      cursor = index + 1
      continue
    }
    TAG_NAME.lastIndex = index + 1
    const match = TAG_NAME.exec(source)
    if (!match) {
      cursor = index + 1
      continue
    }
    const name = match[0]
    const lower = name.toLowerCase()
    if (names && !names.has(lower)) {
      cursor = index + 1
      continue
    }
    const end = tagEnd(source, index + 1 + name.length)
    if (end === -1) break
    const text = source.slice(index, end + 1)
    const selfClosing = /\/\s*>$/.test(text)
    out.push({ name, lower, index, line: lineOf(source, index), text, contentStart: end + 1, selfClosing })
    cursor = end + 1
  }
  return out
}

function tagEnd(source: string, from: number): number {
  let quote = ""
  let braces = 0
  for (let index = from; index < source.length; index++) {
    const char = source[index]
    if (quote) {
      if (char === "\\" ) {
        index += 1
        continue
      }
      if (char === quote) quote = ""
      continue
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char
      continue
    }
    if (char === "{") {
      braces += 1
      continue
    }
    if (char === "}") {
      if (braces > 0) braces -= 1
      continue
    }
    if (char === ">" && braces === 0) return index
  }
  return -1
}

function readBalanced(source: string, open: number, openChar: string, closeChar: string): { value: string; end: number } | undefined {
  let depth = 0
  let quote = ""
  for (let index = open; index < source.length; index++) {
    const char = source[index]
    if (quote) {
      if (char === "\\") {
        index += 1
        continue
      }
      if (char === quote) quote = ""
      continue
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char
      continue
    }
    if (char === openChar) depth += 1
    else if (char === closeChar) {
      depth -= 1
      if (depth === 0) return { value: source.slice(open + 1, index), end: index }
    }
  }
  return undefined
}

/** Parse the attributes of one tag. `{...spread}` sets `spread` and is skipped. */
export function parseAttributes(tagText: string): ParsedTag {
  const attrs = new Map<string, string>()
  let spread = false
  const start = tagText.indexOf("<")
  const nameMatch = start === -1 ? null : TAG_NAME.exec(tagText.slice(start + 1))
  let cursor = nameMatch ? start + 1 + nameMatch[0].length : start + 1
  while (cursor < tagText.length) {
    while (cursor < tagText.length && /\s/.test(tagText.charAt(cursor))) cursor++
    if (cursor >= tagText.length) break
    const char = tagText.charAt(cursor)
    if (char === ">" || char === "/") break
    if (char === "{") {
      const balanced = readBalanced(tagText, cursor, "{", "}")
      if (!balanced) break
      if (balanced.value.trim().startsWith("...")) spread = true
      cursor = balanced.end + 1
      continue
    }
    const nameStart = cursor
    while (cursor < tagText.length && !/[\s=/>]/.test(tagText.charAt(cursor))) cursor++
    const name = tagText.slice(nameStart, cursor)
    if (!name) {
      cursor += 1
      continue
    }
    const lower = name.toLowerCase()
    while (cursor < tagText.length && /\s/.test(tagText.charAt(cursor))) cursor++
    if (tagText.charAt(cursor) !== "=") {
      attrs.set(lower, "")
      continue
    }
    cursor += 1
    while (cursor < tagText.length && /\s/.test(tagText.charAt(cursor))) cursor++
    const valueChar = tagText.charAt(cursor)
    if (valueChar === '"' || valueChar === "'") {
      const end = tagText.indexOf(valueChar, cursor + 1)
      if (end === -1) break
      attrs.set(lower, tagText.slice(cursor + 1, end))
      cursor = end + 1
      continue
    }
    if (valueChar === "{") {
      const balanced = readBalanced(tagText, cursor, "{", "}")
      if (!balanced) break
      if (balanced.value.trim().startsWith("...")) spread = true
      else attrs.set(lower, balanced.value.trim())
      cursor = balanced.end + 1
      continue
    }
    const valueStart = cursor
    while (cursor < tagText.length && !/[\s>]/.test(tagText.charAt(cursor))) cursor++
    attrs.set(lower, tagText.slice(valueStart, cursor))
  }
  return { attrs, spread }
}

/** Inner content of an element, or `undefined` when the closing tag is absent. */
export function contentOf(source: string, tag: UiTag): string | undefined {
  if (tag.selfClosing) return undefined
  const close = `</${tag.name}`
  const end = source.toLowerCase().indexOf(close.toLowerCase(), tag.contentStart)
  if (end === -1) return undefined
  return source.slice(tag.contentStart, end)
}

/** Visible text of a fragment: tags, expressions and entities removed. */
export function visibleText(fragment: string): string {
  let text = fragment.replace(/\{[^{}]*\}/g, " ")
  text = text.replace(/<[^>]*>/g, " ")
  text = text.replace(/&[a-z]+;/gi, " ")
  return text.replace(/\s+/g, " ").trim()
}

export function excerpt(text: string, limit = 160): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`
}

/** Evidence line: `path:line` plus a short excerpt of the offending source. */
export function evidenceAt(path: string, line: number, text: string): string {
  return `${normalizePath(path)}:${line} ${excerpt(text)}`
}

export interface Declaration {
  property: string
  value: string
  line: number
}

/** Split a declaration block on `;` and `,` outside quotes and parentheses. */
export function parseDeclarations(block: string, startLine: number): Declaration[] {
  const out: Declaration[] = []
  let current = ""
  let quote = ""
  let depth = 0
  let line = startLine
  let segmentLine = startLine
  const flush = (): void => {
    const text = current.trim()
    current = ""
    if (!text) return
    const colon = text.indexOf(":")
    if (colon === -1) return
    const property = text.slice(0, colon).trim().toLowerCase()
    const value = text.slice(colon + 1).trim()
    if (property && value) out.push({ property, value, line: segmentLine })
  }
  for (const char of block) {
    if (char === "\n") line++
    if (quote) {
      current += char
      if (char === quote) quote = ""
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === "(") depth++
    if (char === ")") depth = Math.max(0, depth - 1)
    if ((char === ";" || char === ",") && depth === 0) {
      flush()
      segmentLine = line
      continue
    }
    if (current.trim() === "") segmentLine = line
    current += char
  }
  flush()
  return out
}
