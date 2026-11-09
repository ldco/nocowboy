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
import type { CssFile, CssRule } from "./parse"
import { collectTokens, resolveTokenMap, type TokenDeclaration } from "./tokens"

export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const NAMED: Readonly<Record<string, [number, number, number]>> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  lime: [0, 255, 0],
  blue: [0, 0, 255],
  navy: [0, 0, 128],
  teal: [0, 128, 128],
  aqua: [0, 255, 255],
  cyan: [0, 255, 255],
  silver: [192, 192, 192],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  maroon: [128, 0, 0],
  olive: [128, 128, 0],
  purple: [128, 0, 128],
  fuchsia: [255, 0, 255],
  magenta: [255, 0, 255],
  yellow: [255, 255, 0],
  orange: [255, 165, 0],
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function hexPair(text: string): number {
  return Number.parseInt(text, 16)
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const h = ((hue % 360) + 360) % 360
  const s = clamp(saturation, 0, 1)
  const l = clamp(lightness, 0, 1)
  const chroma = (1 - Math.abs(2 * l - 1)) * s
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - chroma / 2
  let rgb: [number, number, number]
  if (h < 60) rgb = [chroma, x, 0]
  else if (h < 120) rgb = [x, chroma, 0]
  else if (h < 180) rgb = [0, chroma, x]
  else if (h < 240) rgb = [0, x, chroma]
  else if (h < 300) rgb = [x, 0, chroma]
  else rgb = [chroma, 0, x]
  return [
    Math.round((rgb[0] + m) * 255),
    Math.round((rgb[1] + m) * 255),
    Math.round((rgb[2] + m) * 255),
  ]
}

function parseAlpha(text: string | undefined): number {
  if (text === undefined) return 1
  const trimmed = text.trim()
  if (!trimmed) return 1
  if (trimmed.endsWith("%")) return clamp(Number.parseFloat(trimmed) / 100, 0, 1)
  return clamp(Number.parseFloat(trimmed), 0, 1)
}

/** Parse a CSS colour literal. Returns `undefined` when the value is not a literal colour. */
export function parseColor(value: string): Rgba | undefined {
  const text = value.trim().toLowerCase()
  if (!text || text === "transparent") return undefined
  if (text === "currentcolor") return undefined
  const named = NAMED[text]
  if (named) return { r: named[0], g: named[1], b: named[2], a: 1 }

  const hex = /^#([0-9a-f]{3,8})$/.exec(text)
  if (hex) {
    const digits = hex[1]
    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b, a] = digits.split("")
      const alpha = digits.length === 4 ? hexPair(a + a) / 255 : 1
      return { r: hexPair(r + r), g: hexPair(g + g), b: hexPair(b + b), a: alpha }
    }
    if (digits.length === 6 || digits.length === 8) {
      const alpha = digits.length === 8 ? hexPair(digits.slice(6)) / 255 : 1
      return {
        r: hexPair(digits.slice(0, 2)),
        g: hexPair(digits.slice(2, 4)),
        b: hexPair(digits.slice(4, 6)),
        a: alpha,
      }
    }
    return undefined
  }

  const rgb = /^rgba?\(([^)]+)\)$/.exec(text)
  if (rgb) {
    const parts = rgb[1].split(/[,/\s]+/).filter((part) => part.length > 0)
    if (parts.length < 3) return undefined
    const channel = (part: string): number => {
      if (part.endsWith("%")) return Math.round((Number.parseFloat(part) / 100) * 255)
      return Math.round(Number.parseFloat(part))
    }
    return { r: clamp(channel(parts[0]), 0, 255), g: clamp(channel(parts[1]), 0, 255), b: clamp(channel(parts[2]), 0, 255), a: parseAlpha(parts[3]) }
  }

  const hsl = /^hsla?\(([^)]+)\)$/.exec(text)
  if (hsl) {
    const parts = hsl[1].split(/[,/\s]+/).filter((part) => part.length > 0)
    if (parts.length < 3) return undefined
    const saturation = Number.parseFloat(parts[1]) / 100
    const lightness = Number.parseFloat(parts[2]) / 100
    const [r, g, b] = hslToRgb(Number.parseFloat(parts[0]), saturation, lightness)
    return { r, g, b, a: parseAlpha(parts[3]) }
  }
  return undefined
}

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

export function contrastFindings(files: readonly CssFile[]): ContrastResult {
  const tokens = resolveTokenMap(files)
  const findings: AuditFinding[] = []
  const stats: ContrastStats = { resolved: 0, unresolved: 0 }
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      if (DISABLED_SELECTOR.test(rule.selector)) continue
      const foreground = lastDeclaration(rule, "color")
      const background = backgroundDeclaration(rule)
      if (!foreground || !background) continue
      if (SKIPPED_VALUE.test(foreground.value) || SKIPPED_VALUE.test(background.value)) continue
      if (/gradient|url\(/i.test(background.value)) continue
      const fg = resolveColor(foreground.value, tokens)
      const bg = resolveColor(background.value, tokens)
      if (!fg || !bg || fg.a < 1 || bg.a < 1) {
        if (/var\s*\(/i.test(foreground.value) || /var\s*\(/i.test(background.value)) stats.unresolved += 1
        continue
      }
      stats.resolved += 1
      const ratio = contrastRatio(fg, bg)
      const required = largeText(rule) ? 3 : 4.5
      if (ratio >= required) continue
      findings.push(
        designFinding({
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
        }),
      )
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

export function themeFindings(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    let background: { property: string; value: string; offset: number } | undefined
    let foreground: { property: string; value: string; offset: number } | undefined
    for (const rule of file.rules) {
      if (!rule.theme || rule.kind !== "style") continue
      for (const declaration of rule.declarations) {
        const property = declaration.property
        if (property.startsWith("--")) {
          if (BG_TOKEN.test(property) && !background) background = { property, value: declaration.value, offset: declaration.offset }
          if (FG_TOKEN.test(property) && !foreground) foreground = { property, value: declaration.value, offset: declaration.offset }
          continue
        }
        if ((property === "background" || property === "background-color") && !background) {
          background = { property, value: declaration.value, offset: declaration.offset }
        }
        if (property === "color" && !foreground) {
          foreground = { property, value: declaration.value, offset: declaration.offset }
        }
      }
    }
    if (background && !foreground) {
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.themeUnpairedForeground,
          path: file.path,
          line: lineOf(file, background.offset),
          message: "theme scope changes the background without a matching foreground; text can keep the light-theme colour",
          evidence: [declarationText(background.property, background.value)],
          symbol: "theme:foreground",
        }),
      )
    } else if (foreground && !background) {
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.themeUnpairedForeground,
          path: file.path,
          line: lineOf(file, foreground.offset),
          message: "theme scope changes the foreground without a matching background; the text can sit on the light-theme surface",
          evidence: [declarationText(foreground.property, foreground.value)],
          symbol: "theme:background",
        }),
      )
    }
  }
  return findings
}
