function maskComment(source: string, out: string[], start: number): number {
  let index = start
  out[index] = " "
  out[index + 1] = " "
  index += 2
  while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
    if (source[index] !== "\n") out[index] = " "
    index += 1
  }
  if (index >= source.length) return index
  out[index] = " "
  if (index + 1 < source.length) out[index + 1] = " "
  return index + 2
}

function maskString(source: string, out: string[], start: number, quote: string): number {
  let index = start
  out[index] = " "
  index += 1
  while (index < source.length) {
    const current = source[index]
    if (current === "\\") {
      out[index] = " "
      if (index + 1 < source.length && source[index + 1] !== "\n") out[index + 1] = " "
      index += 2
      continue
    }
    if (current === quote) {
      out[index] = " "
      return index + 1
    }
    if (current === "\n") return index + 1
    out[index] = " "
    index += 1
  }
  return index
}

/** Comments and string bodies replaced by spaces; newlines and offsets preserved. */
export function maskCss(source: string): string {
  const out = source.split("")
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (char === "/" && source[index + 1] === "*") {
      index = maskComment(source, out, index)
      continue
    }
    if (char === '"' || char === "'") {
      index = maskString(source, out, index, char)
      continue
    }
    index += 1
  }
  return out.join("")
}
