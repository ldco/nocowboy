// Low-level scanning primitives for the source masker: they take a source
// string and an index, and return the index just past the construct.

/**
 * A `/` starts a regex literal only where a value cannot end; after an
 * identifier, number, `)` or `]` it is division. This is the standard
 * approximation and is enough to keep the scanner aligned.
 */
export const VALUE_END = /[A-Za-z0-9_$)\]]/

/** Index just past the quoted string that starts at `start` (the quote). */
export function skipQuoted(source: string, start: number): number {
  const quote = source[start]
  let index = start + 1
  while (index < source.length) {
    const current = source[index]
    if (current === "\\") {
      index += 2
      continue
    }
    if (current === quote) return index + 1
    if (quote !== "`" && current === "\n") return index
    index += 1
  }
  return index
}

/**
 * Index just past the regex literal that starts at `start` (the `/`). Escapes
 * and `[ … ]` character classes are tracked, so a `/`, quote or backtick inside
 * the pattern never ends it.
 */
export function regexEnd(source: string, start: number): number {
  let index = start + 1
  let inClass = false
  while (index < source.length) {
    const current = source[index]
    if (current === "\\") {
      index += 2
      continue
    }
    if (current === "[") inClass = true
    else if (current === "]") inClass = false
    else if (current === "/" && !inClass) return index + 1
    else if (current === "\n") return index
    index += 1
  }
  return index
}

/** Index of the line break that ends the `//` comment, or the end of input. */
export function lineCommentEnd(source: string, start: number): number {
  let index = start + 2
  while (index < source.length && source[index] !== "\n") index++
  return index
}

/** Index just past the closing delimiter of the block comment. */
export function blockCommentEnd(source: string, start: number): number {
  let index = start + 2
  while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index++
  return Math.min(index + 2, source.length)
}

/** True for whitespace — the only characters that do not update `lastSignificant`. */
export function isWhitespace(char: string | undefined): boolean {
  return /\s/.test(char ?? "")
}
