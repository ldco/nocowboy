/**
 * Layout rules: breakpoint sprawl, a root element that masks overflow, and a
 * z-index scale that has no scale.
 *
 * A breakpoint is compared after normalising `rem`/`em` to pixels. The domain
 * does not invent a design scale; it reports the fact that the tree uses more
 * than four distinct widths, which is the point where a media query stops being
 * a system and becomes an accumulation.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding, declarationText, lineOf } from "./emit"
import { selectorList, type CssFile } from "./parse"

const BREAKPOINT = /\((min|max)-width\s*:\s*(\d*\.?\d+)(px|rem|em)\)/gi
const ROOT_SELECTOR = /^(:root|html|body)(?![\w-])/

interface BreakpointUse {
  px: number
  path: string
  line: number
  atRule: string
}

function breakpointUses(files: readonly CssFile[]): BreakpointUse[] {
  const uses: BreakpointUse[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      for (const atRule of rule.atRules) {
        const pattern = new RegExp(BREAKPOINT.source, BREAKPOINT.flags)
        let match: RegExpExecArray | null
        while ((match = pattern.exec(atRule)) !== null) {
          const amount = Number(match[2])
          const unit = match[3].toLowerCase()
          uses.push({
            px: unit === "px" ? amount : amount * 16,
            path: file.path,
            line: file.lines.at(rule.selectorStart),
            atRule,
          })
        }
      }
    }
  }
  return uses
}

interface ZIndexUse {
  value: number
  path: string
  line: number
}

interface ZIndexDeclarations {
  /** Every `z-index` declaration, including token references. */
  declarations: Array<{ path: string; line: number }>
  /** Numeric values only; `var(--layer)` cannot be placed on a scale. */
  numeric: ZIndexUse[]
}

function zIndexDeclarations(files: readonly CssFile[]): ZIndexDeclarations {
  const declarations: Array<{ path: string; line: number }> = []
  const numeric: ZIndexUse[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const declaration of rule.declarations) {
        if (declaration.property !== "z-index") continue
        const line = lineOf(file, declaration.offset)
        declarations.push({ path: file.path, line })
        const value = Number.parseInt(declaration.value.trim(), 10)
        if (!Number.isFinite(value)) continue
        numeric.push({ value, path: file.path, line })
      }
    }
  }
  return { declarations, numeric }
}

function firstBy(files: readonly CssFile[]): (path: string, line: number) => boolean {
  const seen = new Set<string>()
  return (path, line) => {
    const key = `${path}:${line}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }
}

function adHocBreakpoints(files: readonly CssFile[]): AuditFinding[] {
  const uses = breakpointUses(files)
  const byValue = new Map<number, BreakpointUse[]>()
  for (const use of uses) {
    const list = byValue.get(use.px) ?? []
    list.push(use)
    byValue.set(use.px, list)
  }
  const values = [...byValue.keys()].sort((left, right) => left - right)
  if (values.length <= 4) return []
  const findings: AuditFinding[] = []
  const unique = firstBy(files)
  for (const value of values.slice(4)) {
    const occurrences = byValue.get(value) ?? []
    const occurrence = occurrences[0]
    if (!occurrence) continue
    if (!unique(occurrence.path, occurrence.line)) continue
    findings.push(
      designFinding({
        ruleId: DESIGN_RULE_IDS.layoutAdHocBreakpoint,
        path: occurrence.path,
        line: occurrence.line,
        message: `breakpoint ${Math.round(value)}px is one of ${values.length} distinct widths; consolidate onto the design scale`,
        evidence: [occurrence.atRule, `distinct breakpoints: ${values.map((entry) => Math.round(entry)).join(", ")}`],
        symbol: `breakpoint:${Math.round(value)}`,
      }),
    )
  }
  return findings
}

function rootOverflowHidden(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      const root = selectorList(rule.selector).some((selector) => ROOT_SELECTOR.test(selector))
      if (!root) continue
      for (const declaration of rule.declarations) {
        if (!/^overflow(?:-[xy])?$/.test(declaration.property)) continue
        if (!/^hidden$/i.test(declaration.value.trim())) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.layoutRootOverflowHidden,
            path: file.path,
            line: lineOf(file, declaration.offset),
            message: `${rule.selector} sets ${declaration.property}: hidden on the root element, masking overflow instead of fixing it`,
            evidence: [declarationText(declaration.property, declaration.value), `selector: ${rule.selector}`],
            symbol: `${rule.selector}:${declaration.property}`,
          }),
        )
      }
    }
  }
  return findings
}

function extremeZIndex(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const declaration of rule.declarations) {
        if (declaration.property !== "z-index") continue
        const value = Number.parseInt(declaration.value.trim(), 10)
        if (!Number.isFinite(value)) continue
        if (!(value >= 9999 || value <= -1)) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.layoutZIndexExtreme,
            path: file.path,
            line: lineOf(file, declaration.offset),
            message: `${rule.selector} sets z-index: ${value}; an extreme layer creates a stacking trap`,
            evidence: [declarationText("z-index", declaration.value)],
            symbol: `${rule.selector}:z-index:${value}`,
          }),
        )
      }
    }
  }
  return findings
}

function zIndexScale(files: readonly CssFile[]): AuditFinding[] {
  const uses = zIndexDeclarations(files).numeric
  const byValue = new Map<number, ZIndexUse[]>()
  for (const use of uses) {
    if (use.value === 0) continue
    const list = byValue.get(use.value) ?? []
    list.push(use)
    byValue.set(use.value, list)
  }
  const values = [...byValue.keys()].sort((left, right) => left - right)
  if (values.length <= 8) return []
  const findings: AuditFinding[] = []
  for (const value of values.slice(8)) {
    const occurrence = (byValue.get(value) ?? [])[0]
    if (!occurrence) continue
    findings.push(
      designFinding({
        ruleId: DESIGN_RULE_IDS.layoutZIndexScale,
        path: occurrence.path,
        line: occurrence.line,
        message: `z-index ${value} is one of ${values.length} distinct layers; the stacking scale has no vocabulary`,
        evidence: [`distinct z-index values: ${values.join(", ")}`],
        symbol: `z-index:${value}`,
      }),
    )
  }
  return findings
}

interface LayoutAnalysis {
  findings: AuditFinding[]
  breakpoints: number
  breakpointFiles: number
  zIndexDeclarations: number
  zIndexFiles: number
}

export function analyzeLayout(files: readonly CssFile[]): LayoutAnalysis {
  const breakpointUsesList = breakpointUses(files)
  const zUses = zIndexDeclarations(files)
  return {
    findings: [...adHocBreakpoints(files), ...rootOverflowHidden(files), ...extremeZIndex(files), ...zIndexScale(files)],
    breakpoints: new Set(breakpointUsesList.map((use) => Math.round(use.px))).size,
    breakpointFiles: new Set(breakpointUsesList.map((use) => use.path)).size,
    zIndexDeclarations: zUses.declarations.length,
    zIndexFiles: new Set(zUses.declarations.map((use) => use.path)).size,
  }
}
