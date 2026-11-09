/**
 * Key coverage for the TUI i18n catalog: missing keys and orphan keys.
 *
 * Two different questions, two different scans. Keeping them apart is the whole
 * point — merging them into "any known string" would either drown the report in
 * false positives or hide the regression the check exists for.
 *
 * 1. **Missing key.** A source file asks for a key that some locale does not
 *    define. Only *key positions* count, because a plain string literal is not a
 *    key request: a translation call with a literal key, and the data fields
 *    that carry a key (`labelKey`, `descriptionKey`, `titleKey`, `headerKey`,
 *    `questionKey`). Typed paths — `t(field.labelKey)` where the field is
 *    `labelKey: I18n.Key` — are enforced by the typecheck instead; this scan
 *    covers the untyped ones: server-provided `Schema.String` keys and keys
 *    sitting in plain object literals (`.ts` files, tool output).
 *
 * 2. **Orphan key.** A catalog key nothing references. A key counts as
 *    referenced when its exact literal appears anywhere in the scanned sources —
 *    it may be handed to `t()` indirectly through data, a ternary, or a lookup
 *    table — or when it falls under a dynamic key family: a template that
 *    appends a name to a `permission.`-style prefix at runtime. Literal
 *    appearance is deliberately broader than key position: that is the safe
 *    direction for orphans (a false "used" is silent, a false "unused" deletes
 *    a live translation).
 *
 * Both are pure functions over `{ file, text }` pairs so the detector itself can
 * be tested with synthetic fixtures, including the negative ones.
 */

export interface SourceFile {
  readonly file: string
  readonly text: string
}

/** locale → key → translated value. */
export type Catalogs = Record<string, Record<string, string>>

export interface MissingKey {
  readonly key: string
  readonly file: string
  readonly line: number
  /** Locales that do not define the key, in catalog order. */
  readonly absentIn: string[]
}

export interface LocaleGap {
  readonly key: string
  readonly absentIn: string[]
}

export interface CoverageReport {
  /** Distinct keys requested from sources. */
  readonly referenced: number
  readonly missing: MissingKey[]
  /** Keys defined in some locales but not all (parity, independent of usage). */
  readonly inconsistent: LocaleGap[]
  readonly orphans: string[]
}

// A catalog key: dotted namespaces, camelCase segments, no whitespace. Restricting
// to this shape keeps prose and one-off literals out of both scans.
const KEY = String.raw`[A-Za-z0-9_.-]+`

/** A translation call with a string, single-quoted or template literal key. */
const CALL_KEY = new RegExp(String.raw`\bt\(\s*(?:"(${KEY})"|'(${KEY})'|\`(${KEY})\`)`, "g")

/** A data field that carries a key (`labelKey`, `questionKey`, …). */
const DATA_KEY = new RegExp(
  String.raw`\b(?:labelKey|descriptionKey|titleKey|headerKey|questionKey)\s*:\s*(?:"(${KEY})"|'(${KEY})'|\`(${KEY})\`)`,
  "g",
)

/** Dynamic key families: ``t(`permission.${action}`)`` and the data-field form. */
const CALL_FAMILY = new RegExp(String.raw`\bt\(\s*\`(${KEY})\.\$\{`, "g")
const DATA_FAMILY = new RegExp(
  String.raw`\b(?:labelKey|descriptionKey|titleKey|headerKey|questionKey)\s*:\s*\`(${KEY})\.\$\{`,
  "g",
)

/** Every quoted, key-shaped literal — the reference test for orphans. */
const ANY_LITERAL = new RegExp(String.raw`"(${KEY})"|'(${KEY})'|\`(${KEY})\``, "g")

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function firstGroup(match: RegExpMatchArray): string {
  return match[1] ?? match[2] ?? match[3] ?? ""
}

export interface References {
  /** Key → first place it was requested, in scan order. */
  readonly keys: Map<string, { file: string; line: number }>
  /** Prefixes (ending in `.`) of dynamically built keys. */
  readonly families: Set<string>
  /** Literals seen anywhere in the scanned sources. */
  readonly literals: Set<string>
}

/** Collect key positions, dynamic key families and literals from source files. */
export function collectReferences(files: readonly SourceFile[]): References {
  const keys = new Map<string, { file: string; line: number }>()
  const families = new Set<string>()
  const literals = new Set<string>()

  const remember = (file: string, text: string, match: RegExpMatchArray) => {
    const key = firstGroup(match)
    if (key && !keys.has(key)) keys.set(key, { file, line: lineAt(text, match.index ?? 0) })
  }

  for (const { file, text } of files) {
    for (const pattern of [CALL_KEY, DATA_KEY]) {
      pattern.lastIndex = 0
      for (const match of text.matchAll(pattern)) remember(file, text, match)
    }
    for (const pattern of [CALL_FAMILY, DATA_FAMILY]) {
      pattern.lastIndex = 0
      for (const match of text.matchAll(pattern)) families.add(`${firstGroup(match)}.`)
    }
    ANY_LITERAL.lastIndex = 0
    for (const match of text.matchAll(ANY_LITERAL)) {
      const literal = firstGroup(match)
      if (literal) literals.add(literal)
    }
  }

  return { keys, families, literals }
}

/**
 * Compare what the sources request against what the catalogs define.
 * Empty `missing`, `inconsistent` and `orphans` means full RU/EN coverage.
 */
export function checkCoverage(input: { files: readonly SourceFile[]; catalogs: Catalogs }): CoverageReport {
  const locales = Object.keys(input.catalogs)
  const defined = new Map<string, Set<string>>() // key → locales that define it
  for (const locale of locales) {
    for (const key of Object.keys(input.catalogs[locale] ?? {})) {
      const set = defined.get(key) ?? new Set<string>()
      set.add(locale)
      defined.set(key, set)
    }
  }
  const absentIn = (key: string) => locales.filter((locale) => !defined.get(key)?.has(locale))

  const refs = collectReferences(input.files)

  const missing: MissingKey[] = []
  for (const [key, at] of refs.keys) {
    const absent = absentIn(key)
    if (absent.length) missing.push({ key, file: at.file, line: at.line, absentIn: absent })
  }
  missing.sort((a, b) => a.key.localeCompare(b.key) || a.file.localeCompare(b.file) || a.line - b.line)

  const inconsistent: LocaleGap[] = []
  for (const key of defined.keys()) {
    const absent = absentIn(key)
    if (absent.length) inconsistent.push({ key, absentIn: absent })
  }
  inconsistent.sort((a, b) => a.key.localeCompare(b.key))

  const prefixes = [...refs.families]
  const orphans = [...defined.keys()]
    .filter((key) => !refs.literals.has(key) && !prefixes.some((prefix) => key.startsWith(prefix)))
    .sort((a, b) => a.localeCompare(b))

  return { referenced: refs.keys.size, missing, inconsistent, orphans }
}
