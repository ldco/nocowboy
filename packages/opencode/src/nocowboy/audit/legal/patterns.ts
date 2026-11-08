/**
 * Text primitives shared by the legal checks.
 *
 * The legal domain reads code, configuration and documentation as text: a
 * consent attribute, a log call, a region name or a tracker host is a lexical
 * fact, not a type. These helpers keep that reading honest:
 *
 *   - `maskStrings` blanks string literals so a message like `"email sent"`
 *     is not mistaken for a PII value, while template `${...}` expressions
 *     stay visible;
 *   - `callArguments` extracts a balanced argument list, because a log call
 *     can span lines;
 *   - every finding carries `path:line` evidence and the catalog article.
 *
 * Pure: no filesystem, no engine.
 */

import { createFinding, type AuditFinding, type FindingConfidence, type FindingSeverity } from "../finding"
import { fileLanguage } from "../languages/detect"
import { LEGAL_REPRO, LEGAL_RULE_VERSION, legalRule } from "./catalog"

/** A file the legal domain reads; mirrors `SourceFile` from the domain types. */
export interface LegalFile {
  /** Repository-relative path with forward slashes. */
  path: string
  source: string
}

export interface LegalCheckOutput {
  findings: AuditFinding[]
  /**
   * Files this check considered relevant. Zero means the check had nothing to
   * look at and is reported `empty`, never as a clean pass.
   */
  files: number
}

interface TextMatch {
  index: number
  line: number
  text: string
}

export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

export function extensionOf(path: string): string {
  const base = normalizePath(path).slice(normalizePath(path).lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
}

const UI_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "html",
  "htm",
  "vue",
  "svelte",
  "php",
  "erb",
  "ejs",
  "astro",
])

export function isUiPath(path: string): boolean {
  return UI_EXTENSIONS.has(extensionOf(path))
}

const DOC_EXTENSIONS: ReadonlySet<string> = new Set(["md", "markdown", "rst", "txt", "adoc"])

/** Documentation is evidence for policy checks, not runtime code. */
export function isDocPath(path: string): boolean {
  return DOC_EXTENSIONS.has(extensionOf(path))
}

export function lineOf(source: string, index: number): number {
  const clamped = Math.max(0, Math.min(index, source.length))
  let line = 1
  for (let cursor = 0; cursor < clamped; cursor++) {
    if (source.charCodeAt(cursor) === 10) line++
  }
  return line
}

export function lines(source: string): { line: number; text: string }[] {
  return source.split("\n").map((text, index) => ({ line: index + 1, text }))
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

function blank(chars: string[], from: number, to: number): void {
  for (let index = from; index < to; index++) {
    if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " "
  }
}

function skipQuoted(chars: readonly string[], start: number): number {
  const quote = chars[start]
  let cursor = start + 1
  while (cursor < chars.length) {
    if (chars[cursor] === "\\") {
      cursor += 2
      continue
    }
    if (chars[cursor] === quote) return cursor + 1
    cursor++
  }
  return chars.length
}

/** Index of the `}` matching a `${` whose body starts at `start`. */
function expressionEnd(chars: readonly string[], start: number): number {
  let depth = 1
  let cursor = start
  while (cursor < chars.length) {
    const char = chars[cursor]
    if (char === "'" || char === '"' || char === "`") {
      cursor = skipQuoted(chars, cursor)
      continue
    }
    if (char === "{") depth++
    if (char === "}") {
      depth--
      if (depth === 0) return cursor
    }
    cursor++
  }
  return chars.length
}

/**
 * Blank string literal contents while preserving length and line breaks, so a
 * line/column computed on the masked text matches the raw source. Template
 * literal expressions (`${user.email}`) are preserved: they are code, not text.
 */
export function maskStrings(source: string): string {
  const chars = source.split("")
  let index = 0
  while (index < chars.length) {
    const char = chars[index]
    if (char === "'" || char === '"') {
      const end = skipQuoted(chars, index)
      blank(chars, index + 1, end - 1)
      index = end
      continue
    }
    if (char === "`") {
      let cursor = index + 1
      while (cursor < chars.length) {
        if (chars[cursor] === "\\") {
          cursor += 2
          continue
        }
        if (chars[cursor] === "`") break
        if (chars[cursor] === "$" && chars[cursor + 1] === "{") {
          cursor = expressionEnd(chars, cursor + 2) + 1
          continue
        }
        if (chars[cursor] !== "\n" && chars[cursor] !== "\r") chars[cursor] = " "
        cursor++
      }
      index = cursor + 1
      continue
    }
    index++
  }
  return chars.join("")
}

function skipQuotedString(source: string, start: number): number {
  const quote = source[start]
  let cursor = start + 1
  while (cursor < source.length) {
    if (source[cursor] === "\\") {
      cursor += 2
      continue
    }
    if (source[cursor] === quote) return cursor + 1
    cursor++
  }
  return source.length
}

function lineEnd(chars: readonly string[], start: number): number {
  let cursor = start
  while (cursor < chars.length && chars[cursor] !== "\n") cursor++
  return cursor
}

/**
 * Blank comments while keeping length intact.
 *
 * Quote-awareness is deliberately absent: a regex literal such as
 * `/rejectUnauthorized["']?\s*:\s*false/` contains quotes, and a quote-tracking
 * scanner would swallow the rest of the file after it. Treating `//` as a
 * comment only at a token boundary (and never after `:`, so `postgres://` and
 * `https://` survive) is robust; the cost is a false negative when a string
 * literally contains ` // `, never a false positive.
 */
function maskComments(source: string): string {
  const chars = source.split("")
  let index = 0
  while (index < chars.length) {
    const char = chars[index]
    const previous = index === 0 ? "" : chars[index - 1]
    const startsToken = previous === "" || /[\s;(){}\[\],]/.test(previous)
    if (char === "/" && chars[index + 1] === "/" && startsToken) {
      const end = lineEnd(chars, index)
      blank(chars, index, end)
      index = end
      continue
    }
    if (char === "/" && chars[index + 1] === "*" && startsToken) {
      const close = source.indexOf("*/", index + 2)
      const end = close === -1 ? chars.length : close + 2
      blank(chars, index, end)
      index = end
      continue
    }
    if (char === "#" && startsToken) {
      const end = lineEnd(chars, index)
      blank(chars, index, end)
      index = end
      continue
    }
    index++
  }
  return chars.join("")
}

const REGEX_PRECEDING = "=([{,;:!&|?+-*%^~<>"

function startsRegexLiteral(chars: readonly string[], index: number): boolean {
  let cursor = index - 1
  while (cursor >= 0 && (chars[cursor] === " " || chars[cursor] === "\t")) cursor--
  if (cursor < 0 || chars[cursor] === "\n" || chars[cursor] === "\r") return true
  const previous = chars[cursor]
  if (REGEX_PRECEDING.includes(previous)) return true
  if (!/[a-z]/i.test(previous)) return false
  let start = cursor
  while (start >= 0 && /[a-z]/i.test(chars[start])) start--
  const word = chars.slice(start + 1, cursor + 1).join("")
  return /^(?:return|case|typeof|instanceof|delete|void|throw|new|in|of|yield|await)$/.test(word)
}

/** Index of the closing `/` of a regex literal, or -1 when this is not one. */
function regexLiteralEnd(chars: readonly string[], start: number): number {
  let inClass = false
  let cursor = start + 1
  while (cursor < chars.length) {
    const char = chars[cursor]
    if (char === "\n" || char === "\r") return -1
    if (char === "\\") {
      cursor += 2
      continue
    }
    if (char === "[") inClass = true
    else if (char === "]") inClass = false
    else if (char === "/" && !inClass) return cursor
    cursor++
  }
  return -1
}

/**
 * Blank regex literals, flags included, while keeping length intact.
 *
 * The legal rules match lexical option names; a detector's own regex
 * (`/^\s*insecureSkipVerify\s*:\s*true\s*$/im`) contains that name and must not
 * be read as a live setting. Division is not a regex: the opening `/` must
 * follow a token that can start an expression, never a word, `)` or `]`.
 */
function maskRegexLiterals(source: string): string {
  const chars = source.split("")
  let index = 0
  while (index < chars.length) {
    if (chars[index] !== "/" || chars[index + 1] === "/" || chars[index + 1] === "*") {
      index++
      continue
    }
    if (!startsRegexLiteral(chars, index)) {
      index++
      continue
    }
    const end = regexLiteralEnd(chars, index)
    if (end === -1) {
      index++
      continue
    }
    blank(chars, index, end + 1)
    let flags = end + 1
    while (flags < chars.length && /[a-z]/i.test(chars[flags])) {
      chars[flags] = " "
      flags++
    }
    index = flags
  }
  return chars.join("")
}

const maskedCache = new WeakMap<LegalFile, string>()

/**
 * The literal-masked view of a file, computed once per file object. Comments
 * and regex literals are blanked; strings stay for the structured-data quote
 * guard. Every check in a scan receives the same normalized file objects, so
 * eight passes over the same source cost one mask instead of eight on a 2 000-
 * file tree.
 */
export function codeOf(file: LegalFile): string {
  const cached = maskedCache.get(file)
  if (cached !== undefined) return cached
  // Documentation keeps its `#` headings (a "withdrawal" section is evidence);
  // code and config are comment- and regex-masked.
  const value = isDocPath(file.path) ? file.source : maskRegexLiterals(maskComments(file.source))
  maskedCache.set(file, value)
  return value
}

/** Quoted-string content ranges in one line. */
function quoteRanges(line: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  let index = 0
  while (index < line.length) {
    const char = line[index]
    if (char !== "'" && char !== '"' && char !== "`") {
      index++
      continue
    }
    let cursor = index + 1
    while (cursor < line.length) {
      if (line[cursor] === "\\") {
        cursor += 2
        continue
      }
      if (line[cursor] === char) break
      cursor++
    }
    ranges.push({ start: index + 1, end: Math.min(cursor, line.length) })
    index = cursor + 1
  }
  return ranges
}

/** Whether an index on the line falls inside a quoted string value. */
export function insideQuotes(line: string, index: number): boolean {
  return quoteRanges(line).some((range) => index >= range.start && index < range.end)
}

/** Text of a balanced call argument list, starting at the `(` index. */
export function callArguments(source: string, openParenIndex: number): string {
  let depth = 1
  let cursor = openParenIndex + 1
  while (cursor < source.length) {
    const char = source[cursor]
    if (char === "'" || char === '"' || char === "`") {
      cursor = skipQuotedString(source, cursor)
      continue
    }
    if (char === "(") depth++
    if (char === ")") {
      depth--
      if (depth === 0) return source.slice(openParenIndex + 1, cursor)
    }
    cursor++
  }
  return source.slice(openParenIndex + 1)
}

/** Personal-data identifiers. A log or schema that names one is a signal. */
const PII_TOKENS: readonly string[] = [
  "email",
  "phone",
  "mobilephone",
  "mobile_phone",
  "passport",
  "passportnumber",
  "passport_number",
  "snils",
  "inn",
  "password",
  "passwd",
  "pwd",
  "cardnumber",
  "card_number",
  "cvv",
  "cvc",
  "birthdate",
  "birth_date",
  "dob",
  "homeaddress",
  "home_address",
  "postaladdress",
  "postal_address",
  "fullname",
  "full_name",
  "firstname",
  "first_name",
  "lastname",
  "last_name",
  "middlename",
  "middle_name",
  "taxid",
  "tax_id",
  "iban",
  "bankaccount",
  "bank_account",
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const PII_ALTERNATION = PII_TOKENS.map(escapeRegExp).join("|")

/**
 * A PII value: a property access (`.email`, Go's `.Email`) or a bare
 * identifier (`email`). Matching on masked text keeps a static message such as
 * `"email sent"` out of the result.
 */
export const PII_VALUE = new RegExp(`(?:\\.\\s*(?:${PII_ALTERNATION})\\b)|\\b(?:${PII_ALTERNATION})\\b`, "i")

/**
 * A PII *field declaration*: the token followed by a separator and a type. A
 * prose word in a JSX label ("lock your phone") is not a schema field; matching
 * the bare token in a file that happens to declare a type was a false-positive
 * class on the real tree.
 */
const FIELD_TYPES =
  "String|string|Int|int|BigInt|bigint|Float|float|Double|double|Decimal|decimal|Boolean|boolean|Bool|bool|DateTime|datetime|Timestamp|timestamp|Date|date|Json|json|Jsonb|jsonb|Bytes|bytes|Bytea|bytea|Text|text|Varchar|varchar|Char|char|Integer|integer|Numeric|numeric|Uuid|uuid|Longtext|longtext|Blob|blob"

/**
 * Tokens are matched with their capitalised spelling and an optional camel/snake
 * suffix (`emailAddress`, `phone_number`). The suffix is case-sensitive so
 * `inn` does not match `innerHeight` — a real false-positive class.
 */
const PII_ALTERNATION_CASED = [...new Set(PII_TOKENS.flatMap((token) => [token, token.charAt(0).toUpperCase() + token.slice(1)]))].join("|")
export const PII_FIELD = new RegExp(
  `\\b(?:${PII_ALTERNATION_CASED})(?:[A-Z]\\w*|_\\w+)?\\s*(?:[?:]\\s*|\\s+(?:${FIELD_TYPES})\\b)`,
)

/** Log/print entry points whose arguments are persisted. */
export const LOG_CALL =
  /(?:\bconsole\s*\.\s*(?:log|info|warn|error|debug|trace)|(?<![\w.])logger\s*\.\s*\w+|(?<![\w.])log\s*\.\s*(?:info|warn|error|debug|trace|notice)|\blogging\s*\.\s*\w+|\bprint\s*\(|\bfmt\s*\.\s*Print\w*|\bprintln!|\beprintln!|\btracing\s*::\s*\w+!)/g

/** Build a legal finding: article in the message, `path:line` as first evidence. */
export function legalFinding(input: {
  ruleId: string
  path: string
  line: number
  symbol: string
  severity: FindingSeverity
  confidence: FindingConfidence
  detail: string
  evidence?: readonly string[]
  message: string
}): AuditFinding {
  const rule = legalRule(input.ruleId)
  const path = normalizePath(input.path)
  const line = Math.max(1, Math.trunc(input.line))
  return createFinding({
    language: fileLanguage(path)?.language ?? "unknown",
    ruleId: rule.id,
    ruleVersion: LEGAL_RULE_VERSION,
    severity: input.severity,
    confidence: input.confidence,
    detector: rule.detector,
    path,
    line,
    symbol: input.symbol,
    evidence: [`${path}:${line} ${input.detail}`, ...(input.evidence ?? [])],
    repro: LEGAL_REPRO,
    message: `[${rule.article}] ${input.message}`,
  })
}

/** Unique file count for a set of paths. */
export function fileCount(paths: Iterable<string>): number {
  return new Set(paths).size
}

/** A short, single-line excerpt for evidence. */
export function excerpt(text: string, limit = 160): string {
  const compact = text.replace(/\s+/g, " ").trim()
  return compact.length > limit ? `${compact.slice(0, limit - 1)}…` : compact
}
