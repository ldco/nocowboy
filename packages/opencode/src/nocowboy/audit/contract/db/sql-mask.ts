/**
 * SQL masking: blank comments and string literals while preserving offsets.
 *
 * Split from `sql.ts` to keep `maskSql` small and the adapter file within its
 * size budget.
 */

function blankRange(out: string[], from: number, to: number): void {
  for (let index = from; index < to && index < out.length; index++) {
    if (out[index] !== "\n") out[index] = " "
  }
}

function lineStop(source: string, index: number): number {
  const end = source.indexOf("\n", index)
  return end === -1 ? source.length : end
}

function quoteStop(source: string, index: number): number {
  let cursor = index + 1
  while (cursor < source.length) {
    if (source.charAt(cursor) !== "'") {
      cursor++
      continue
    }
    if (source.charAt(cursor + 1) === "'") {
      cursor += 2
      continue
    }
    break
  }
  return Math.min(cursor + 1, source.length)
}

/** Blank SQL comments and single-quoted strings, preserving offsets. */
export function maskSql(source: string): string {
  const out = source.split("")
  let index = 0
  while (index < source.length) {
    const ch = source.charAt(index)
    const next = source.charAt(index + 1)
    if (ch === "-" && next === "-") {
      const stop = lineStop(source, index)
      blankRange(out, index, stop)
      index = stop
      continue
    }
    if (ch === "#") {
      const stop = lineStop(source, index)
      blankRange(out, index, stop)
      index = stop
      continue
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2)
      const stop = end === -1 ? source.length : end + 2
      blankRange(out, index, stop)
      index = stop
      continue
    }
    if (ch === "'") {
      const stop = quoteStop(source, index)
      blankRange(out, index + 1, stop - 1)
      index = stop
      continue
    }
    index++
  }
  return out.join("")
}
