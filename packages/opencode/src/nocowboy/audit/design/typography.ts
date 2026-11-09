/**
 * Typography rules: literal font sizes, a cramped line box, a measure that is
 * too long to read, and a scale whose steps are indistinguishable.
 *
 * The scale rule compares raw font sizes after normalising `rem`/`em`/`pt` to
 * pixels. It is a hypothesis: two near-identical steps may be deliberate for a
 * dense UI, but they are never a scale. `var()` values are not compared because
 * the token layer is where the scale lives.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding, declarationText, lineOf } from "./emit"
import type { CssFile, CssRule } from "./parse"
import { collectTokens } from "./tokens"

const LENGTH = /^(-?\d*\.?\d+)(px|rem|em|pt)$/i
const UNITLESS = /^-?\d*\.?\d+$/
const MEASURE = /^(\d*\.?\d+)ch$/i

function toPixels(amount: number, unit: string): number {
  switch (unit.toLowerCase()) {
    case "rem":
    case "em":
      return amount * 16
    case "pt":
      return (amount * 4) / 3
    default:
      return amount
  }
}

function rawFontSizes(files: readonly CssFile[]): Array<{ file: CssFile; rule: CssRule; value: string; px: number; line: number }> {
  const out: Array<{ file: CssFile; rule: CssRule; value: string; px: number; line: number }> = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const declaration of rule.declarations) {
        if (declaration.property !== "font-size") continue
        if (/var\s*\(/i.test(declaration.value)) continue
        const match = LENGTH.exec(declaration.value.trim())
        if (!match) continue
        out.push({
          file,
          rule,
          value: declaration.value.trim(),
          px: toPixels(Number(match[1]), match[2]),
          line: lineOf(file, declaration.offset),
        })
      }
    }
  }
  return out
}

const TYPOGRAPHY_TOKEN = /(?:^|[-_])(?:font|type|typography|leading|line-height)(?:[-_]|$)/i

/** A literal font size is only "hardcoded" when the tree has a type vocabulary to use instead. */
function hasTypographyTokens(files: readonly CssFile[]): boolean {
  return collectTokens(files).some((token) => TYPOGRAPHY_TOKEN.test(token.name))
}

function hardcodedFontSize(files: readonly CssFile[]): AuditFinding[] {
  if (!hasTypographyTokens(files)) return []
  const findings: AuditFinding[] = []
  for (const entry of rawFontSizes(files)) {
    findings.push(
      designFinding({
        ruleId: DESIGN_RULE_IDS.typographyHardcodedSize,
        path: entry.file.path,
        line: entry.line,
        message: `${entry.rule.selector} hardcodes font-size: ${entry.value} while the tree declares typography tokens`,
        evidence: [declarationText("font-size", entry.value), `selector: ${entry.rule.selector}`],
        symbol: `${entry.rule.selector}:font-size`,
      }),
    )
  }
  return findings
}

function lineHeightRules(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      const fontSizes = rule.declarations
        .filter((declaration) => declaration.property === "font-size")
        .map((declaration) => LENGTH.exec(declaration.value.trim()))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => toPixels(Number(match[1]), match[2]))
      for (const declaration of rule.declarations) {
        if (declaration.property !== "line-height") continue
        const value = declaration.value.trim()
        if (/var\s*\(/i.test(value)) continue
        const unitless = UNITLESS.exec(value)
        const pixels = LENGTH.exec(value)
        const percent = /^(\d*\.?\d+)%$/.exec(value)
        let cramped = false
        let detail = ""
        if (unitless) {
          const amount = Number(unitless[0])
          cramped = amount < 1
          detail = `${amount} is below 1`
        } else if (pixels) {
          const amount = toPixels(Number(pixels[1]), pixels[2])
          const font = fontSizes[0]
          if (font !== undefined && amount < font) {
            cramped = true
            detail = `${Math.round(amount)}px is smaller than the ${Math.round(font)}px font size`
          }
        } else if (percent) {
          const amount = Number(percent[1])
          cramped = amount < 100
          detail = `${amount}% is below 100%`
        }
        if (!cramped) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.typographyLineHeight,
            path: file.path,
            line: lineOf(file, declaration.offset),
            message: `${rule.selector} sets a cramped line-height (${detail})`,
            evidence: [declarationText("line-height", value), `selector: ${rule.selector}`],
            symbol: `${rule.selector}:line-height`,
          }),
        )
      }
    }
  }
  return findings
}

function longMeasure(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const declaration of rule.declarations) {
        if (declaration.property !== "max-width") continue
        if (/var\s*\(/i.test(declaration.value)) continue
        const match = MEASURE.exec(declaration.value.trim())
        if (!match) continue
        const measure = Number(match[1])
        if (!(measure > 90)) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.typographyLongMeasure,
            path: file.path,
            line: lineOf(file, declaration.offset),
            message: `${rule.selector} allows a ${measure}ch measure; long lines lose the reader's place`,
            evidence: [declarationText("max-width", declaration.value)],
            symbol: `${rule.selector}:max-width`,
          }),
        )
      }
    }
  }
  return findings
}

function inconsistentScale(files: readonly CssFile[]): AuditFinding[] {
  const sizes = rawFontSizes(files)
    .slice()
    .sort((left, right) => left.px - right.px || left.file.path.localeCompare(right.file.path) || left.line - right.line)
  const findings: AuditFinding[] = []
  const seen = new Set<string>()
  for (let index = 1; index < sizes.length; index++) {
    const previous = sizes[index - 1]
    const current = sizes[index]
    const delta = current.px - previous.px
    if (!(delta > 0 && delta <= 1)) continue
    const symbol = `${current.rule.selector}:font-size:${current.value}`
    if (seen.has(symbol)) continue
    seen.add(symbol)
    findings.push(
      designFinding({
        ruleId: DESIGN_RULE_IDS.typographyInconsistentScale,
        path: current.file.path,
        line: current.line,
        message: `font sizes ${previous.value} and ${current.value} differ by ${Math.round(delta * 100) / 100}px; the scale has near-duplicate steps`,
        evidence: [
          `${previous.value} (${previous.file.path}:${previous.line})`,
          `${current.value} (${current.file.path}:${current.line})`,
        ],
        symbol,
      }),
    )
  }
  return findings
}

export function typographyFindings(files: readonly CssFile[]): AuditFinding[] {
  return [...hardcodedFontSize(files), ...lineHeightRules(files), ...longMeasure(files), ...inconsistentScale(files)]
}
