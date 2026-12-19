/**
 * CSS architecture rules: selector weight, cascade layers, and declarations
 * that fight themselves inside one block.
 *
 * An id selector is flagged because it is a specificity cliff: one `#app` and
 * every later override needs another id. A high-specificity selector is a
 * measured threshold, not taste. A duplicate declaration is only flagged when
 * both values are plain literals: a vendor-prefixed or `var()` fallback pair is
 * progressive enhancement and stays silent.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding, declarationText, lineOf } from "./emit"
import { selectorIds, selectorList, specificityOf, type CssFile, type CssRule } from "./parse"

function idSelectors(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const selector of selectorList(rule.selector)) {
        const ids = selectorIds(selector)
        if (ids.length === 0) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.cssIdSelector,
            path: file.path,
            line: lineOf(file, rule.selectorStart),
            message: `selector ${selector} uses an id, creating a specificity cliff`,
            evidence: [`selector: ${selector}`, `ids: ${ids.map((id) => `#${id}`).join(", ")}`],
            symbol: selector,
          }),
        )
      }
    }
  }
  return findings
}

function highSpecificity(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const selector of selectorList(rule.selector)) {
        const specificity = specificityOf(selector)
        if (specificity.ids > 0) continue
        if (specificity.classes < 5) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.cssHighSpecificity,
            path: file.path,
            line: lineOf(file, rule.selectorStart),
            message: `selector ${selector} has specificity (0,${specificity.classes},${specificity.types}), making overrides fragile`,
            evidence: [`selector: ${selector}`, `specificity: 0,${specificity.classes},${specificity.types}`],
            symbol: selector,
          }),
        )
      }
    }
  }
  return findings
}

const VENDOR_VALUE = /^-(?:webkit|moz|ms|o)-/i

type DeclarationKind = "redundant" | "duplicate"

function isProgressFallback(first: CssRule["declarations"][number], next: CssRule["declarations"][number]): boolean {
  return (
    VENDOR_VALUE.test(first.value.trim()) ||
    /var\s*\(/i.test(first.value) ||
    /var\s*\(/i.test(next.value) ||
    /!\s*important/i.test(next.value)
  )
}

function declarationKind(
  first: CssRule["declarations"][number],
  next: CssRule["declarations"][number],
): DeclarationKind | undefined {
  if (first.value.trim().toLowerCase() === next.value.trim().toLowerCase()) return "redundant"
  if (isProgressFallback(first, next)) return undefined
  return "duplicate"
}

function duplicateDeclarations(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      const byProperty = new Map<string, typeof rule.declarations>()
      for (const declaration of rule.declarations) {
        if (declaration.property.startsWith("--")) continue
        const list = byProperty.get(declaration.property) ?? []
        list.push(declaration)
        byProperty.set(declaration.property, list)
      }
      for (const [property, declarations] of byProperty) {
        if (declarations.length < 2) continue
        const first = declarations[0]
        for (const declaration of declarations.slice(1)) {
          const kind = declarationKind(first, declaration)
          if (!kind) continue
          const same = kind === "redundant"
          findings.push(
            designFinding({
              ruleId: same ? DESIGN_RULE_IDS.cssRedundantDeclaration : DESIGN_RULE_IDS.cssDuplicateDeclaration,
              path: file.path,
              line: lineOf(file, declaration.offset),
              message: same
                ? `${rule.selector} declares ${property} twice with the same value`
                : `${rule.selector} declares ${property} twice with competing values`,
              evidence: [
                declarationText(property, first.value),
                declarationText(property, declaration.value),
                `selector: ${rule.selector}`,
              ],
              symbol: `${rule.selector}:${property}:${same ? "redundant" : "duplicate"}`,
            }),
          )
        }
      }
    }
  }
  return findings
}

function emptyRules(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      if (rule.declarations.length > 0) continue
      const body = file.masked.slice(rule.blockStart + 1, rule.blockEnd).trim()
      if (body !== "") continue
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.cssEmptyRule,
          path: file.path,
          line: lineOf(file, rule.selectorStart),
          message: `rule ${rule.selector} has an empty declaration block`,
          evidence: [`selector: ${rule.selector}`],
          symbol: rule.selector,
        }),
      )
    }
  }
  return findings
}

function importantOutsideLayer(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (file.layers.length === 0) continue
    for (const rule of file.rules) {
      if (rule.kind !== "style" || rule.layer !== undefined) continue
      for (const declaration of rule.declarations) {
        if (!/!\s*important/i.test(declaration.value)) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.cssImportantOutsideLayer,
            path: file.path,
            line: lineOf(file, declaration.offset),
            message: `${rule.selector} uses !important outside every cascade layer, defeating the layer order`,
            evidence: [declarationText(declaration.property, declaration.value), `layers: ${file.layers.map((layer) => layer.name).join(", ")}`],
            symbol: `${rule.selector}:${declaration.property}`,
          }),
        )
      }
    }
  }
  return findings
}

export function architectureFindings(files: readonly CssFile[]): AuditFinding[] {
  return [
    ...idSelectors(files),
    ...highSpecificity(files),
    ...duplicateDeclarations(files),
    ...emptyRules(files),
    ...importantOutsideLayer(files),
  ]
}
