// Template-literal scanner for the source masker.

import { VALUE_END, blockCommentEnd, isWhitespace, lineCommentEnd, regexEnd, skipQuoted } from "./mask-scan"

type Frame = { kind: "template" } | { kind: "expression"; depth: number; lastSignificant: string }

/** Drop the closed frame and mark the parent expression as value-ended. */
function closeTemplate(stack: Frame[]): void {
  stack.pop()
  const parent = stack[stack.length - 1]
  if (parent?.kind === "expression") parent.lastSignificant = "x"
}

/** Scan one character of template text; returns the next index. */
function scanTemplateText(source: string, index: number, stack: Frame[]): number {
  const char = source[index]
  if (char === "\\") return Math.min(index + 2, source.length)
  if (char === "`") {
    closeTemplate(stack)
    return index + 1
  }
  if (char === "$" && source[index + 1] === "{") {
    stack.push({ kind: "expression", depth: 0, lastSignificant: "" })
    return index + 2
  }
  return index + 1
}

/** Track brace depth inside the expression; depth 0 `}` closes the frame. */
function applyBrace(char: string, index: number, frame: Extract<Frame, { kind: "expression" }>, stack: Frame[]): number {
  if (char === "{" || frame.depth > 0) {
    frame.depth += char === "{" ? 1 : -1
    frame.lastSignificant = char
    return index + 1
  }
  stack.pop()
  return index + 1
}

/** Scan one character of a `${ … }` expression; returns the next index. */
function scanExpression(source: string, index: number, frame: Extract<Frame, { kind: "expression" }>, stack: Frame[]): number {
  const char = source[index]
  if (char === "`") {
    stack.push({ kind: "template" })
    return index + 1
  }
  if (char === '"' || char === "'") {
    frame.lastSignificant = "x"
    return skipQuoted(source, index)
  }
  if (char === "/" && source[index + 1] === "/") return lineCommentEnd(source, index)
  if (char === "/" && source[index + 1] === "*") return blockCommentEnd(source, index)
  if (char === "/" && !VALUE_END.test(frame.lastSignificant)) {
    frame.lastSignificant = "x"
    return regexEnd(source, index)
  }
  if (char === "{" || char === "}") return applyBrace(char, index, frame, stack)
  if (!isWhitespace(char)) frame.lastSignificant = char ?? ""
  return index + 1
}

/**
 * End of the template literal that starts at `start` (the opening backtick):
 * the index just past its closing backtick.
 *
 * A `${ … }` expression is scanned as code with its own brace depth, so a
 * nested template literal inside an interpolation closes at its own backtick
 * instead of ending the outer literal. The expression is real code: strings,
 * comments and regex literals are skipped with the same rules as the top-level
 * scanner. Without the regex branch a `/` inside `${}` (for example
 * `${value.replace(/`/g, "'")}`) starts a pattern whose quotes and backticks
 * would open frames, so the scanner desynchronises and blanks the rest of the
 * file — which hides real exports and makes the audit report a false clean.
 */
export function templateEnd(source: string, start: number): number {
  const stack: Frame[] = [{ kind: "template" }]
  let index = start + 1
  while (index < source.length && stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (!frame) break
    index = frame.kind === "template" ? scanTemplateText(source, index, stack) : scanExpression(source, index, frame, stack)
  }
  return index
}
