import { dump, load } from "js-yaml"

// Minimal replacement for `gray-matter`. gray-matter hard-depends on js-yaml 3 and
// calls the removed `safeLoad` API, so it breaks as soon as js-yaml 4 is resolved
// (the repository pins js-yaml 4 via an override). Markdown frontmatter is YAML in
// every NoCowboy file, so one parser is enough.

export type Result<T extends Record<string, any> = Record<string, any>> = {
  data: T
  content: string
}

const OPEN = /^---[ \t]*\r?\n/
const CLOSE = /^---[ \t]*\r?$/m

export function parse<T extends Record<string, any> = Record<string, any>>(text: string): Result<T> {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const open = OPEN.exec(source)
  if (!open) return { data: {} as T, content: source }

  const rest = source.slice(open[0].length)
  const close = CLOSE.exec(rest)
  if (!close) return { data: {} as T, content: source }

  const data = load(rest.slice(0, close.index))
  if (data === undefined || data === null) return { data: {} as T, content: after(rest, close) }
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new Error("frontmatter must be a YAML mapping")
  }
  return { data: data as T, content: after(rest, close) }
}

export function stringify(content: string, data: Record<string, any> = {}): string {
  const yaml = dump(data, { lineWidth: -1, noRefs: true }).trimEnd()
  return `---\n${yaml}\n---\n${content}`
}

export const Frontmatter = { parse, stringify }

function after(rest: string, close: RegExpExecArray) {
  const tail = rest.slice(close.index + close[0].length)
  if (tail.startsWith("\r\n")) return tail.slice(2)
  if (tail.startsWith("\n")) return tail.slice(1)
  return tail
}
