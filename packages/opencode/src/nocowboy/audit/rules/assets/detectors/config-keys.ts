/**
 * Duplicate-key detection for JSON/JSONC, YAML and TOML.
 *
 * Duplicate keys are config drift: one value silently wins and reviewers see
 * only the other. Parsers hide this, so the scanners below read the text.
 */

export interface DuplicateKey {
  key: string
  offset: number
}

interface JsonString {
  value: string
  end: number
}

function readJsonString(source: string, start: number): JsonString {
  let index = start + 1
  let value = ""
  while (index < source.length) {
    const character = source[index]
    if (character === "\\") {
      value += source[index + 1] ?? ""
      index += 2
      continue
    }
    if (character === '"') return { value, end: index + 1 }
    value += character
    index++
  }
  return { value, end: index }
}

/** Duplicate object keys in JSON/JSONC text. Values are skipped, strings respected. */
export function jsonDuplicateKeys(source: string): DuplicateKey[] {
  const out: DuplicateKey[] = []
  const stack: Array<{ keys: Set<string>; object: boolean }> = []
  let index = 0
  let expectKey = false
  while (index < source.length) {
    const character = source[index]
    if (character === '"') {
      const read = readJsonString(source, index)
      const top = stack[stack.length - 1]
      if (top?.object && expectKey) {
        if (top.keys.has(read.value)) out.push({ key: read.value, offset: index })
        else top.keys.add(read.value)
        expectKey = false
      }
      index = read.end
      continue
    }
    if (character === "{") {
      stack.push({ keys: new Set(), object: true })
      expectKey = true
    } else if (character === "[") {
      stack.push({ keys: new Set(), object: false })
      expectKey = false
    } else if (character === "}" || character === "]") {
      stack.pop()
      expectKey = false
    } else if (character === ",") {
      expectKey = stack[stack.length - 1]?.object === true
    }
    index++
  }
  return out
}

export function yamlDuplicateKeys(source: string): DuplicateKey[] {
  const out: DuplicateKey[] = []
  const stack: Array<{ indent: number; keys: Set<string> }> = []
  let offset = 0
  for (const line of source.split("\n")) {
    const match = /^(\s*)([A-Za-z0-9_.-]+)\s*:/.exec(line)
    if (match && !/^\s*-/.test(line)) {
      const indent = match[1].length
      while (stack.length > 0 && indent < stack[stack.length - 1].indent) stack.pop()
      const frame = stack[stack.length - 1]
      if (!frame || indent > frame.indent) stack.push({ indent, keys: new Set() })
      const current = stack[stack.length - 1]
      const key = match[2]
      if (current.keys.has(key)) out.push({ key, offset: offset + match[0].indexOf(key) })
      else current.keys.add(key)
    }
    offset += line.length + 1
  }
  return out
}

export function tomlDuplicateKeys(source: string): DuplicateKey[] {
  const out: DuplicateKey[] = []
  const tables = new Map<string, Set<string>>()
  let section = ""
  let offset = 0
  for (const line of source.split("\n")) {
    const trimmed = line.trim()
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(trimmed)
    if (header) {
      section = trimmed.startsWith("[[") ? `${header[1]}\u0000${offset}` : header[1]
      offset += line.length + 1
      continue
    }
    const key = /^([A-Za-z0-9_.-]+)\s*=/.exec(trimmed)
    if (key && !trimmed.startsWith("#")) {
      const keys = tables.get(section) ?? new Set<string>()
      tables.set(section, keys)
      if (keys.has(key[1])) out.push({ key: key[1], offset: offset + line.indexOf(key[1]) })
      else keys.add(key[1])
    }
    offset += line.length + 1
  }
  return out
}
