/**
 * Interaction-state rules: a hover surface with no keyboard focus style, and a
 * focus ring removed without a replacement.
 *
 * Both are accessibility facts, not taste. The first is per file: if a
 * stylesheet styles `:hover` anywhere and never mentions `:focus` or
 * `:focus-visible`, the keyboard path has no affordance. The second is per
 * block: `outline: none` on a focus selector with no `box-shadow` replacement
 * deletes the only visible indicator.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding, declarationText, lineOf } from "./emit"
import { selectorList, type CssFile } from "./parse"

const HOVER = /:hover\b/
const FOCUS = /:focus(?:-visible|-within)?\b/
const DISABLED = /:disabled\b|\[disabled(?:[~|^$*]?=|\])|\[aria-disabled/i
const ACTIVE = /:active\b/

export interface StateCoverage {
  hover: number
  focus: number
  active: number
  disabled: number
}

export function stateCoverage(files: readonly CssFile[]): StateCoverage {
  const coverage: StateCoverage = { hover: 0, focus: 0, active: 0, disabled: 0 }
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      if (HOVER.test(rule.selector)) coverage.hover += 1
      if (FOCUS.test(rule.selector)) coverage.focus += 1
      if (ACTIVE.test(rule.selector)) coverage.active += 1
      if (DISABLED.test(rule.selector)) coverage.disabled += 1
    }
  }
  return coverage
}

function missingFocusVisible(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    const hover = file.rules.find((rule) => rule.kind === "style" && HOVER.test(rule.selector))
    if (!hover) continue
    const focus = file.rules.some((rule) => rule.kind === "style" && FOCUS.test(rule.selector))
    if (focus) continue
    findings.push(
      designFinding({
        ruleId: DESIGN_RULE_IDS.stateMissingFocusVisible,
        path: file.path,
        line: lineOf(file, hover.selectorStart),
        message: "the stylesheet styles :hover but never :focus or :focus-visible; keyboard users get no feedback",
        evidence: [`hover selector: ${hover.selector}`],
        symbol: "state:focus-visible",
      }),
    )
  }
  return findings
}

function removedFocusOutline(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      if (!FOCUS.test(rule.selector)) continue
      if (/:not\(\s*:focus-visible\s*\)/.test(rule.selector)) continue
      const outline = rule.declarations.find(
        (declaration) => declaration.property === "outline" && /^(?:none|0|0px|0 0|0px 0px)$/i.test(declaration.value.trim()),
      )
      if (!outline) continue
      const replacementOutline = rule.declarations.some(
        (declaration) => declaration.property === "outline" && !/^(?:none|0|0px)$/i.test(declaration.value.trim()),
      )
      const replacementShadow = rule.declarations.some(
        (declaration) => declaration.property === "box-shadow" && !/^none$/i.test(declaration.value.trim()),
      )
      if (replacementOutline || replacementShadow) continue
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.stateFocusOutlineRemoved,
          path: file.path,
          line: lineOf(file, outline.offset),
          message: `${rule.selector} removes the focus outline without an alternative indicator`,
          evidence: [declarationText("outline", outline.value), `selector: ${rule.selector}`],
          symbol: `${rule.selector}:focus-indicator`,
        }),
      )
    }
  }
  return findings
}

export function stateFindings(files: readonly CssFile[]): AuditFinding[] {
  return [...missingFocusVisible(files), ...removedFocusOutline(files)]
}

/** State families missing from the tree; empty when all four are present. */
export function missingStateFamilies(coverage: StateCoverage): string[] {
  const missing: string[] = []
  if (coverage.hover === 0) missing.push("hover")
  if (coverage.focus === 0) missing.push("focus")
  if (coverage.active === 0) missing.push("active")
  if (coverage.disabled === 0) missing.push("disabled")
  return missing
}

export function hasStateSelector(file: CssFile): boolean {
  return file.rules.some(
    (rule) =>
      rule.kind === "style" &&
      selectorList(rule.selector).some(
        (selector) => HOVER.test(selector) || FOCUS.test(selector) || ACTIVE.test(selector) || DISABLED.test(selector),
      ),
  )
}
