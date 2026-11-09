/**
 * Deterministic CSS structural parser for the design domain.
 *
 * The audit cannot run a browser, so it needs a parser that is small, pure and
 * stable: selectors, declaration blocks, conditional at-rules, cascade layers
 * and the theme scopes that make a declaration intentional. Comments and
 * string literals are masked with spaces of the same length, so a `}` inside
 * `content: "}"` cannot move a block boundary while every offset still points
 * at the original source.
 *
 * It is deliberately not a browser-grade parser: values are kept verbatim,
 * nesting (`&`) is flattened to a combined selector, and a construct it cannot
 * structure is skipped rather than interpreted. The rules are responsible for
 * treating what they see as a hypothesis.
 */

import { LineIndex } from "../rules/assets/detectors/shared"
import type { SourceFile } from "./types"

const CSS_EXTENSIONS: ReadonlySet<string> = new Set(["css", "scss", "sass", "less"])

export function cssExtension(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

export function isStyleSheet(path: string): boolean {
  return CSS_EXTENSIONS.has(cssExtension(path))
}

export interface CssDeclaration {
  /** Lowercased property name. */
  property: string
  /** Verbatim value, trimmed. */
  value: string
  /** 0-based offset of the property in the file. */
  offset: number
}

export interface CssRule {
  path: string
  selector: string
  selectorStart: number
  declarations: CssDeclaration[]
  /** Enclosing conditional at-rules, outermost first. */
  atRules: readonly string[]
  /** True when a theme scope (dark media/attribute/class) encloses the rule. */
  theme: boolean
  /** Cascade layer the rule lives in, when declared. */
  layer?: string
  /** 0-based offsets of the `{` and its matching `}`. */
  blockStart: number
  blockEnd: number
  kind: "style" | "font-face" | "property"
}

interface CssLayerDeclaration {
  name: string
  offset: number
  /** `true` for `@layer name { … }`, `false` for `@layer name;`. */
  block: boolean
}

export interface CssFile {
  path: string
  source: string
  /** Comment/string-masked copy with identical offsets. */
  masked: string
  lines: LineIndex
  rules: CssRule[]
  layers: CssLayerDeclaration[]
  /** Theme scope openings (media/attribute/class text) found in the file. */
  themeScopes: string[]
}

interface ParseContext {
  atRules: readonly string[]
  layer?: string
  theme: boolean
}

const EMPTY_CONTEXT: ParseContext = { atRules: [], theme: false }

/** Comments and string bodies replaced by spaces; newlines and offsets preserved. */
export function maskCss(source: string): string {
  const out = source.split("")
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (char === "/" && source[index + 1] === "*") {
      out[index] = " "
      out[index + 1] = " "
      index += 2
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] !== "\n") out[index] = " "
        index += 1
      }
      if (index < source.length) {
        out[index] = " "
        if (index + 1 < source.length) out[index + 1] = " "
        index += 2
      }
      continue
    }
    if (char === '"' || char === "'") {
      const quote = char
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
          index += 1
          break
        }
        if (current === "\n") {
          index += 1
          break
        }
        out[index] = " "
        index += 1
      }
      continue
    }
    index += 1
  }
  return out.join("")
}

function matchBrace(masked: string, open: number): number {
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

function collapse(text: string): string {
  return text.trim().replace(/\s+/g, " ")
}

/** Read the prelude that ends at a top-level `{` or `;`. */
function readPrelude(masked: string, start: number, limit: number): { end: number; delimiter: "{" | ";" | "none" } {
  let paren = 0
  let bracket = 0
  for (let index = start; index < limit; index++) {
    const char = masked[index]
    if (char === "(") paren += 1
    else if (char === ")") paren = Math.max(0, paren - 1)
    else if (char === "[") bracket += 1
    else if (char === "]") bracket = Math.max(0, bracket - 1)
    else if (paren === 0 && bracket === 0 && char === "{") return { end: index, delimiter: "{" }
    else if (paren === 0 && bracket === 0 && char === ";") return { end: index, delimiter: ";" }
    else if (paren === 0 && bracket === 0 && char === "}") return { end: index, delimiter: "none" }
  }
  return { end: limit, delimiter: "none" }
}

const DARK_SCOPE = [
  /prefers-color-scheme\s*:\s*dark/i,
  /\[data-theme\s*=\s*["']?dark/i,
  /\[data-color-mode\s*=\s*["']?dark/i,
  /(?:^|[\s,>+~(])\.(?:dark|theme-dark)(?:[\s,{:.#[]|$)/,
]

export function isDarkScope(text: string): boolean {
  return DARK_SCOPE.some((pattern) => pattern.test(text))
}

function atRuleName(prelude: string): string {
  const match = /^@([A-Za-z-]+)/.exec(prelude)
  return match ? match[1].toLowerCase() : ""
}

function layerNames(prelude: string): string[] {
  const rest = prelude.replace(/^@layer\s*/i, "").trim()
  if (!rest) return ["(anonymous)"]
  return rest
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

const DECLARATION_CONTAINERS: ReadonlySet<string> = new Set(["font-face", "property", "counter-style", "page", "font-palette-values"])

interface ParserState {
  masked: string
  source: string
  path: string
  rules: CssRule[]
  layers: CssLayerDeclaration[]
  themeScopes: string[]
}

function pushDeclaration(rule: CssRule | undefined, state: ParserState, start: number, end: number): void {
  if (!rule) return
  const masked = state.masked.slice(start, end)
  let paren = 0
  let colon = -1
  for (let index = 0; index < masked.length; index++) {
    const char = masked[index]
    if (char === "(") paren += 1
    else if (char === ")") paren = Math.max(0, paren - 1)
    else if (char === ":" && paren === 0) {
      colon = index
      break
    }
  }
  if (colon <= 0) return
  const property = collapse(state.source.slice(start, start + colon)).toLowerCase()
  const value = state.source.slice(start + colon + 1, end).trim()
  if (!property || !value) return
  if (property.startsWith("@")) return
  rule.declarations.push({ property, value, offset: start })
}

function combineSelector(parent: string, child: string): string {
  if (!parent) return child
  if (child.includes("&")) return child.replace(/&/g, parent)
  return `${parent} ${child}`
}

function parseBlock(
  state: ParserState,
  open: number,
  close: number,
  rule: CssRule | undefined,
  context: ParseContext,
): void {
  let index = open + 1
  while (index < close) {
    while (index < close && /[\s;]/.test(state.masked[index])) index += 1
    if (index >= close) break
    if (state.masked[index] === "}") {
      index += 1
      continue
    }
    const segmentStart = index
    const prelude = readPrelude(state.masked, index, close)
    if (prelude.delimiter === "none") {
      // A trailing declaration without a terminating semicolon.
      pushDeclaration(rule, state, segmentStart, prelude.end)
      break
    }
    const text = collapse(state.source.slice(segmentStart, prelude.end))
    if (prelude.delimiter === ";") {
      if (text.startsWith("@")) handleAtRuleStatement(state, text, segmentStart)
      else pushDeclaration(rule, state, segmentStart, prelude.end)
      index = prelude.end + 1
      continue
    }

    // prelude.delimiter === "{"
    const blockClose = matchBrace(state.masked, prelude.end)
    if (blockClose === -1) break
    if (text.startsWith("@")) {
      handleAtRuleBlock(state, text, segmentStart, prelude.end, blockClose, rule, context)
    } else {
      const selector = combineSelector(rule ? rule.selector : "", text)
      const theme = context.theme || isDarkScope(selector)
      if (theme && !context.theme) state.themeScopes.push(selector)
      const child: CssRule = {
        path: state.path,
        selector,
        selectorStart: segmentStart,
        declarations: [],
        atRules: [...context.atRules],
        theme,
        ...(context.layer !== undefined ? { layer: context.layer } : {}),
        blockStart: prelude.end,
        blockEnd: blockClose,
        kind: "style",
      }
      state.rules.push(child)
      parseBlock(state, prelude.end, blockClose, child, context)
    }
    index = blockClose + 1
  }
}

function handleAtRuleStatement(state: ParserState, text: string, offset: number): void {
  const name = atRuleName(text)
  if (name !== "layer") return
  for (const layer of layerNames(text)) state.layers.push({ name: layer, offset, block: false })
}

function handleAtRuleBlock(
  state: ParserState,
  text: string,
  preludeStart: number,
  open: number,
  close: number,
  rule: CssRule | undefined,
  context: ParseContext,
): void {
  const name = atRuleName(text)
  if (name === "keyframes" || name === "-webkit-keyframes" || name === "-moz-keyframes") return

  if (name === "layer") {
    const names = layerNames(text)
    for (const layer of names) state.layers.push({ name: layer, offset: preludeStart, block: true })
    const layer = names[names.length - 1]
    parseBlock(state, open, close, rule, { ...context, layer })
    return
  }

  if (DECLARATION_CONTAINERS.has(name)) {
    const container: CssRule = {
      path: state.path,
      selector: text,
      selectorStart: preludeStart,
      declarations: [],
      atRules: [...context.atRules],
      theme: context.theme,
      ...(context.layer !== undefined ? { layer: context.layer } : {}),
      blockStart: open,
      blockEnd: close,
      kind: name === "font-face" ? "font-face" : "property",
    }
    state.rules.push(container)
    parseBlock(state, open, close, container, context)
    return
  }

  // Conditional at-rules: @media, @supports, @container, @scope, @starting-style.
  const theme = context.theme || isDarkScope(text)
  if (theme && !context.theme) state.themeScopes.push(text)
  const nested: ParseContext = { ...context, atRules: [...context.atRules, text], theme }

  if (rule) {
    // Declarations inside a conditional nested in a style rule belong to the
    // parent selector, now guarded by the condition.
    const copy: CssRule = {
      path: state.path,
      selector: rule.selector,
      selectorStart: rule.selectorStart,
      declarations: [],
      atRules: [...nested.atRules],
      theme,
      ...(context.layer !== undefined ? { layer: context.layer } : {}),
      blockStart: open,
      blockEnd: close,
      kind: "style",
    }
    parseBlock(state, open, close, copy, nested)
    if (copy.declarations.length > 0) state.rules.push(copy)
    return
  }
  parseBlock(state, open, close, undefined, nested)
}

/** Parse one stylesheet. Deterministic and side-effect free. */
export function parseCssFile(file: SourceFile): CssFile {
  const masked = maskCss(file.source)
  const state: ParserState = {
    masked,
    source: file.source,
    path: file.path,
    rules: [],
    layers: [],
    themeScopes: [],
  }
  let index = 0
  while (index < masked.length) {
    while (index < masked.length && /[\s;]/.test(masked[index])) index += 1
    if (index >= masked.length) break
    const prelude = readPrelude(masked, index, masked.length)
    if (prelude.delimiter === "none") break
    const text = collapse(file.source.slice(index, prelude.end))
    if (prelude.delimiter === ";") {
      handleAtRuleStatement(state, text, index)
      index = prelude.end + 1
      continue
    }
    const close = matchBrace(masked, prelude.end)
    if (close === -1) break
    if (text.startsWith("@")) {
      handleAtRuleBlock(state, text, index, prelude.end, close, undefined, EMPTY_CONTEXT)
    } else {
      const theme = isDarkScope(text)
      if (theme) state.themeScopes.push(text)
      const rule: CssRule = {
        path: file.path,
        selector: text,
        selectorStart: index,
        declarations: [],
        atRules: [],
        theme,
        blockStart: prelude.end,
        blockEnd: close,
        kind: "style",
      }
      state.rules.push(rule)
      parseBlock(state, prelude.end, close, rule, EMPTY_CONTEXT)
    }
    index = close + 1
  }
  return {
    path: file.path,
    source: file.source,
    masked,
    lines: new LineIndex(file.source),
    rules: state.rules,
    layers: state.layers,
    themeScopes: state.themeScopes,
  }
}

/** Class names a selector mentions (`.a.b:hover` -> `a`, `b`). */
export function selectorClasses(selector: string): string[] {
  const out: string[] = []
  const pattern = /\.(-?[A-Za-z_][\w-]*)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(selector)) !== null) out.push(match[1])
  return out
}

/** Ids a selector mentions (`#app .x:hover` -> `app`). */
export function selectorIds(selector: string): string[] {
  const out: string[] = []
  const pattern = /#(-?[A-Za-z_][\w-]*)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(selector)) !== null) out.push(match[1])
  return out
}

/** Every selector in a comma-separated selector list, trimmed. */
export function selectorList(selector: string): string[] {
  return selector
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

export interface Specificity {
  ids: number
  classes: number
  types: number
}

/** Approximate specificity: ids, class/attribute/pseudo-class, type selectors. */
export function specificityOf(selector: string): Specificity {
  const withoutIds = selector.replace(/#(-?[A-Za-z_][\w-]*)/g, " ")
  const ids = (selector.match(/#-?[A-Za-z_][\w-]*/g) ?? []).length
  const classes = (withoutIds.match(/\.[A-Za-z_][\w-]*/g) ?? []).length + (selector.match(/\[/g) ?? []).length
  const singleColonPseudo = (withoutIds.match(/:(?!:)[A-Za-z-]+/g) ?? []).length
  const withoutClasses = withoutIds
    .replace(/\.[A-Za-z_][\w-]*/g, " ")
    .replace(/:{1,2}[A-Za-z-]+(?:\([^)]*\))?/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/&/g, " ")
  const types = (withoutClasses.match(/(?:^|[\s>+~,(])([A-Za-z][\w-]*)/g) ?? []).length
  return { ids, classes: classes + singleColonPseudo, types }
}
