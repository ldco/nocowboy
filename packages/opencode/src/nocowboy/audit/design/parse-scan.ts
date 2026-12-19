export function matchBrace(masked: string, open: number): number {
  let depth = 0
  for (let index = open; index < masked.length; index++) {
    const char = masked[index]
    if (char === "{") depth += 1
    else if (char === "}") {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

export function collapse(text: string): string {
  return text.trim().replace(/\s+/g, " ")
}

function preludeDelimiter(char: string): "{" | ";" | "none" | undefined {
  if (char === "{") return "{"
  if (char === ";") return ";"
  if (char === "}") return "none"
  return undefined
}

/** Read the prelude that ends at a top-level `{` or `;`. */
export function readPrelude(masked: string, start: number, limit: number): { end: number; delimiter: "{" | ";" | "none" } {
  let paren = 0
  let bracket = 0
  for (let index = start; index < limit; index++) {
    const char = masked[index]
    if (char === "(") paren += 1
    else if (char === ")") paren = Math.max(0, paren - 1)
    else if (char === "[") bracket += 1
    else if (char === "]") bracket = Math.max(0, bracket - 1)
    else if (paren === 0 && bracket === 0) {
      const delimiter = preludeDelimiter(char)
      if (delimiter) return { end: index, delimiter }
    }
  }
  return { end: limit, delimiter: "none" }
}
