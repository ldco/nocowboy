/**
 * Colour and theme rules: WCAG contrast for a foreground/background pair that
 * sits in one declaration block, and a dark theme that changes the background
 * without a matching foreground.
 *
 * Colours are resolved through `var(--token)` when the token is declared in a
 * root scope. A pair whose variables do not resolve is not guessed: it is
 * counted as unresolved and the coverage ledger reports the hole instead of a
 * clean verdict.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding, declarationText, lineOf } from "./emit"
import type { CssDeclaration, CssFile, CssRule } from "./parse"
import { collectTokens, resolveTokenMap, type TokenDeclaration } from "./tokens"
import { parseColor, type Rgba } from "./color-parse"

export { parseColor, type Rgba }

function resolveColor(value: string, tokens: ReadonlyMap<string, string>, depth = 0): Rgba | undefined {
  if (depth > 5) return undefined
  const trimmed = value.trim().replace(/\s*!important\s*$/i, "")
  const reference = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)$/.exec(trimmed)
  if (reference) {
    const token = tokens.get(reference[1]) ?? reference[2]
    if (token === undefined) return undefined
    return resolveColor(token, tokens, depth + 1)
  }
  return parseColor(trimmed)
}

function relativeLuminance(color: Rgba): number {
  const channel = (value: number): number => {
    const normalized = value / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

export function contrastRatio(foreground: Rgba, background: Rgba): number {
  const first = relativeLuminance(foreground)
  const second = relativeLuminance(background)
  const lighter = Math.max(first, second)
  const darker = Math.min(first, second)
  return (lighter + 0.05) / (darker + 0.05)
}

const SKIPPED_VALUE = /(?:currentcolor|inherit|transparent|unset|revert)/i
const DISABLED_SELECTOR = /:disabled|\[disabled|\[aria-disabled/i

function lastDeclaration(rule: CssRule, property: string) {
  let found: CssRule["declarations"][number] | undefined
  for (const declaration of rule.declarations) if (declaration.property === property) found = declaration
  return found
}

function backgroundDeclaration(rule: CssRule) {
  const color = lastDeclaration(rule, "background-color")
  if (color) return color
  return lastDeclaration(rule, "background")
}

function largeText(rule: CssRule): boolean {
  const size = lastDeclaration(rule, "font-size")
  if (!size) return false
  const match = /^(-?\d*\.?\d+)(px|rem|em|pt)$/i.exec(size.value.trim())
  if (!match) return false
  const px = match[2].toLowerCase() === "pt" ? (Number(match[1]) * 4) / 3 : match[2].toLowerCase() === "px" ? Number(match[1]) : Number(match[1]) * 16
  const weight = lastDeclaration(rule, "font-weight")
  const bold = weight !== undefined && (weight.value.trim() === "bold" || Number.parseInt(weight.value, 10) >= 700)
  return px >= 24 || (bold && px >= 18.66)
}

export interface ContrastStats {
  resolved: number
  unresolved: number
}

interface ContrastResult {
  findings: AuditFinding[]
  stats: ContrastStats
}

function hasVar(declaration: CssDeclaration): boolean {
  return /var\s*\(/i.test(declaration.value)
}

function skippedPair(foreground: CssDeclaration, background: CssDeclaration): boolean {
  if (SKIPPED_VALUE.test(foreground.value) || SKIPPED_VALUE.test(background.value)) return true
  return /gradient|url\(/i.test(background.value)
}

function contrastFinding(
  file: CssFile,
  rule: CssRule,
  tokens: ReadonlyMap<string, string>,
  stats: ContrastStats,
): AuditFinding | undefined {
  if (DISABLED_SELECTOR.test(rule.selector)) return undefined
  const foreground = lastDeclaration(rule, "color")
  const background = backgroundDeclaration(rule)
  if (!foreground || !background) return undefined
  if (skippedPair(foreground, background)) return undefined
  const fg = resolveColor(foreground.value, tokens)
  const bg = resolveColor(background.value, tokens)
  if (!fg || !bg || fg.a < 1 || bg.a < 1) {
    if (hasVar(foreground) || hasVar(background)) stats.unresolved += 1
    return undefined
  }
  stats.resolved += 1
  const ratio = contrastRatio(fg, bg)
  const required = largeText(rule) ? 3 : 4.5
  if (ratio >= required) return undefined
  return designFinding({
    ruleId: DESIGN_RULE_IDS.colorContrast,
    path: file.path,
    line: lineOf(file, foreground.offset),
    message: `${rule.selector} contrast is ${Math.round(ratio * 100) / 100}:1, below the WCAG AA ${required}:1 minimum`,
    evidence: [
      declarationText("color", foreground.value),
      declarationText(background.property, background.value),
      `ratio: ${Math.round(ratio * 100) / 100}:1`,
    ],
    symbol: `${rule.selector}:contrast`,
    severity: ratio < 3 ? "error" : "warning",
  })
}

export function contrastFindings(files: readonly CssFile[]): ContrastResult {
  const tokens = resolveTokenMap(files)
  const findings: AuditFinding[] = []
  const stats: ContrastStats = { resolved: 0, unresolved: 0 }
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      const finding = contrastFinding(file, rule, tokens, stats)
      if (finding) findings.push(finding)
    }
  }
  return { findings, stats }
}

const SEMANTIC_TOKEN = /(?:^--|[-_])(?:color[-_])?(bg|background|surface|canvas|text|foreground|fg|ink|primary|secondary|accent|danger|error|success|warning|info|border|ring)(?:[-_]|$)/i
const BG_TOKEN = /(?:^|[_-])(bg|background|surface|canvas)(?:[_-]|$)/i
const FG_TOKEN = /(?:^|[_-])(text|foreground|fg|ink)(?:[_-]|$)/i

export function semanticTokenNames(tokens: readonly TokenDeclaration[]): string[] {
  const names = new Set<string>()
  for (const token of tokens) if (SEMANTIC_TOKEN.test(token.name)) names.add(token.name)
  return [...names].sort()
}

interface ThemeDecl {
  property: string
  value: string
  offset: number
}

interface ThemePair {
  background?: ThemeDecl
  foreground?: ThemeDecl
}

function pairingTarget(property: string): "background" | "foreground" | undefined {
  if (property.startsWith("--")) {
    if (BG_TOKEN.test(property)) return "background"
    if (FG_TOKEN.test(property)) return "foreground"
    return undefined
  }
  if (property === "background" || property === "background-color") return "background"
  if (property === "color") return "foreground"
  return undefined
}

function collectThemePair(file: CssFile): ThemePair {
  const pair: ThemePair = {}
  for (const rule of file.rules) {
    if (rule.kind !== "style" || !rule.theme) continue
    for (const declaration of rule.declarations) {
      const target = pairingTarget(declaration.property)
      if (!target || pair[target]) continue
      pair[target] = { property: declaration.property, value: declaration.value, offset: declaration.offset }
    }
  }
  return pair
}

function unpairedThemeFinding(file: CssFile, pair: ThemePair): AuditFinding | undefined {
  if (pair.background && !pair.foreground) {
    return designFinding({
      ruleId: DESIGN_RULE_IDS.themeUnpairedForeground,
      path: file.path,
      line: lineOf(file, pair.background.offset),
      message: "theme scope changes the background without a matching foreground; text can keep the light-theme colour",
      evidence: [declarationText(pair.background.property, pair.background.value)],
      symbol: "theme:foreground",
    })
  }
  if (pair.foreground && !pair.background) {
    return designFinding({
      ruleId: DESIGN_RULE_IDS.themeUnpairedForeground,
      path: file.path,
      line: lineOf(file, pair.foreground.offset),
      message: "theme scope changes the foreground without a matching background; the text can sit on the light-theme surface",
      evidence: [declarationText(pair.foreground.property, pair.foreground.value)],
      symbol: "theme:background",
    })
  }
  return undefined
}

export function themeFindings(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    const finding = unpairedThemeFinding(file, collectThemePair(file))
    if (finding) findings.push(finding)
  }
  return findings
}
