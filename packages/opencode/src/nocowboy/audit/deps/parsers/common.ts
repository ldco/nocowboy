/**
 * Shared text helpers for the dependency parsers.
 *
 * The parsers read text formats directly: no lockfile library, no YAML/TOML
 * dependency. The helpers here are deliberately small and total — a malformed
 * input returns `undefined` and the caller records the file as unchecked
 * instead of throwing.
 */

/** 1-based line of the first occurrence of `needle`, or 1 when absent. */
export function lineOf(content: string, needle: string): number {
  if (!needle) return 1
  const index = content.indexOf(needle)
  if (index < 0) return 1
  let line = 1
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line += 1
  return line
}

/** Strip a trailing `#` comment from a TOML/shell-like line, respecting quotes. */
export function stripHashComment(line: string): string {
  let quote: string | undefined
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quote) {
      if (char === "\\") {
        i += 1
        continue
      }
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === "#") return line.slice(0, i)
  }
  return line
}

/** Unquote a TOML/JSON-ish scalar; returns the raw trimmed text for bare values. */
export function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\")
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function splitOnce(value: string, separator: string): [string, string] | undefined {
  const index = value.indexOf(separator)
  if (index < 0) return undefined
  return [value.slice(0, index), value.slice(index + separator.length)]
}

/**
 * Remove `//` and block comments from JSON-with-comments, preserving string
 * content. A comment inside a quoted value is left untouched.
 */
export function stripJsonComments(text: string): string {
  let out = ""
  let quote = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const next = text[i + 1]
    if (quote) {
      out += char
      if (char === "\\") {
        if (next !== undefined) {
          out += next
          i += 1
        }
      } else if (char === '"') quote = false
      continue
    }
    if (char === '"') {
      quote = true
      out += char
      continue
    }
    if (char === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1
      if (i < text.length) out += "\n"
      continue
    }
    if (char === "/" && next === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1
      i += 1
      continue
    }
    out += char
  }
  return out
}

/** Remove trailing commas from JSON-with-comments output. */
export function stripTrailingCommas(text: string): string {
  let out = ""
  let quote = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      out += char
      if (char === "\\") {
        out += text[i + 1] ?? ""
        i += 1
      } else if (char === '"') quote = false
      continue
    }
    if (char === '"') {
      quote = true
      out += char
      continue
    }
    if (char === ",") {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j += 1
      if (text[j] === "}" || text[j] === "]") continue
    }
    out += char
  }
  return out
}

export function parseJsonc(text: string): unknown {
  return JSON.parse(stripTrailingCommas(stripJsonComments(text)))
}

/** Parse an inline TOML value into a string, number, boolean or inline table. */
type TomlValue = string | number | boolean | Record<string, string | number | boolean>
export function parseTomlValue(raw: string): TomlValue {
  const value = raw.trim()
  if (value.startsWith("{") && value.endsWith("}")) {
    const table: Record<string, string | number | boolean> = {}
    for (const part of splitTopLevel(value.slice(1, -1), ",")) {
      const pair = splitOnce(part, "=")
      if (!pair) continue
      const key = unquote(pair[0])
      if (key) {
        const parsed = parseTomlValue(pair[1])
        table[key] = typeof parsed === "object" ? JSON.stringify(parsed) : parsed
      }
    }
    return table
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    // Arrays are joined into one string only for diagnostics; the parsers do
    // not need element structure.
    return value
  }
  if (value === "true") return true
  if (value === "false") return false
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value)
  return unquote(value)
}

/** Split on a separator at bracket depth zero, respecting quotes. */
export function splitTopLevel(value: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | undefined
  let start = 0
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (quote) {
      if (char === "\\") {
        i += 1
        continue
      }
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === "{" || char === "[" || char === "(") depth += 1
    else if (char === "}" || char === "]" || char === ")") depth -= 1
    else if (char === separator && depth === 0) {
      parts.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(value.slice(start).trim())
  return parts.filter((part) => part !== "")
}

interface TomlSection {
  /** Table path, e.g. `["package"]` or `["package","metadata"]`. Empty for root keys. */
  path: string[]
  /** True for `[[table]]` array-of-tables headers. */
  array: boolean
  values: Record<string, TomlValue>
  /** 1-based line of the section header (or 1 for root). */
  line: number
}

/**
 * Minimal TOML reader: table headers, array-of-tables headers and `key = value`
 * assignments. It intentionally ignores nested inline structures the dependency
 * parsers do not read. A line that is neither a header nor an assignment is
 * skipped; the caller still gets every section it can use.
 */
export function parseTomlSections(content: string): TomlSection[] {
  const sections: TomlSection[] = [{ path: [], array: false, values: {}, line: 1 }]
  let current = sections[0]
  const lines = content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = stripHashComment(raw).trim()
    if (line === "") continue
    const header = /^\[\[?(.+?)\]\]?$/.exec(line)
    if (header) {
      const path = splitTopLevel(header[1], ".").map(unquote)
      current = { path, array: line.startsWith("[["), values: {}, line: index + 1 }
      sections.push(current)
      continue
    }
    const assignment = splitOnce(line, "=")
    if (!assignment) continue
    const key = unquote(assignment[0]).trim()
    if (key === "") continue
    current.values[key] = parseTomlValue(assignment[1])
  }
  return sections
}

/** String value of a TOML field, or `undefined`. */
export function tomlString(value: TomlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined
}

/** Extract XML attributes from a tag body: `name="value"`. */
export function xmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g
  let match = pattern.exec(tag)
  while (match) {
    attrs[match[1]] = match[2]
    match = pattern.exec(tag)
  }
  return attrs
}

/** Text of the first `<name>…</name>` child of `xml`, trimmed, or `undefined`. */
export function xmlChild(xml: string, name: string): string | undefined {
  const pattern = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i")
  const match = pattern.exec(xml)
  if (!match) return undefined
  return match[1].trim() || undefined
}

/** Split a Python requirement line into name, extras and version spec. */
interface PythonRequirement {
  name: string
  constraint: string
  exact?: string
}
export function parsePythonRequirement(raw: string): PythonRequirement | undefined {
  const line = raw.split(";")[0].trim()
  if (line === "" || line.startsWith("#") || line.startsWith("-")) return undefined
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(line)) return undefined
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[([^\]]*)\])?\s*(.*)$/.exec(line)
  if (!match) return undefined
  const name = match[1]
  const rest = match[3].trim()
  const exactMatch = /^==\s*([^\s,]+)$/.exec(rest)
  return {
    name,
    constraint: rest,
    ...(exactMatch ? { exact: exactMatch[1] } : {}),
  }
}
