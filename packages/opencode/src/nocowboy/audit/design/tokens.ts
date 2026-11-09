/**
 * Design-token rules: literal radii/shadows/type stacks, a token declared twice
 * in the same root scope, and a token whose value competes across root scopes.
 *
 * A token redefined on a component selector is a local override, not drift:
 * only root scopes (`:root`, `html`, `:host`, `body`) and theme scopes are
 * compared. Theme-scoped declarations are intentional overrides and are
 * excluded from the drift comparison — a light/dark pair is the design system
 * working, not two sources of truth.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding, declarationText, lineOf } from "./emit"
import { selectorList, type CssFile, type CssRule } from "./parse"

export interface TokenDeclaration {
  name: string
  value: string
  path: string
  line: number
  offset: number
  theme: boolean
  selector: string
}

const ROOT_SELECTOR = /^(:root|html|:host|body)(?![\w-])/

export function isRootScope(rule: CssRule): boolean {
  if (rule.theme) return true
  return selectorList(rule.selector).some((selector) => ROOT_SELECTOR.test(selector))
}

/** Every custom-property declaration in the parsed tree, in source order. */
export function collectTokens(files: readonly CssFile[]): TokenDeclaration[] {
  const out: TokenDeclaration[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      for (const declaration of rule.declarations) {
        if (!declaration.property.startsWith("--")) continue
        out.push({
          name: declaration.property,
          value: declaration.value,
          path: file.path,
          line: lineOf(file, declaration.offset),
          offset: declaration.offset,
          theme: rule.theme,
          selector: rule.selector,
        })
      }
    }
  }
  return out
}

/**
 * Resolve a token to its base value. Non-theme root declarations win; a
 * theme-only token still resolves so contrast can be evaluated.
 */
export function resolveTokenMap(files: readonly CssFile[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const file of files) {
    for (const rule of file.rules) {
      if (!isRootScope(rule)) continue
      for (const declaration of rule.declarations) {
        if (!declaration.property.startsWith("--")) continue
        const existing = map.get(declaration.property)
        if (existing !== undefined && rule.theme) continue
        if (existing === undefined || !rule.theme) map.set(declaration.property, declaration.value)
      }
    }
  }
  return map
}

const GENERIC_KEYWORDS = /^(?:inherit|initial|unset|revert|revert-layer)$/i
const RADIUS_PROPERTY = /(?:^border(?:-(?:top|right|bottom|left))?(?:-(?:start|end))?-radius$|^border-radius$)/
const SHADOW_PROPERTY = /^(?:box-shadow|text-shadow|-webkit-box-shadow|drop-shadow)$/

function literalDeclarations(
  files: readonly CssFile[],
  match: (property: string) => boolean,
  ruleId: string,
  message: (rule: CssRule, property: string, value: string) => string,
  shouldSkip?: (value: string) => boolean,
): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      for (const declaration of rule.declarations) {
        if (declaration.property.startsWith("--")) continue
        if (!match(declaration.property)) continue
        const value = declaration.value.trim()
        if (!value || GENERIC_KEYWORDS.test(value)) continue
        if (/var\s*\(/i.test(value)) continue
        if (shouldSkip?.(value)) continue
        findings.push(
          designFinding({
            ruleId,
            path: file.path,
            line: lineOf(file, declaration.offset),
            message: message(rule, declaration.property, value),
            evidence: [declarationText(declaration.property, value), `selector: ${rule.selector}`],
            symbol: `${rule.selector}:${declaration.property}`,
          }),
        )
      }
    }
  }
  return findings
}

function zeroOnly(value: string): boolean {
  return value
    .split(/\s+/)
    .every((part) => /^0(?:px|rem|em|%)?$/.test(part))
}

function hardcodedRadius(files: readonly CssFile[]): AuditFinding[] {
  return literalDeclarations(
    files,
    (property) => RADIUS_PROPERTY.test(property),
    DESIGN_RULE_IDS.tokenHardcodedRadius,
    (rule, property, value) => `${rule.selector} hardcodes ${property}: ${value} instead of a radius token`,
    (value) => zeroOnly(value) || /^50%$/.test(value),
  )
}

function hardcodedShadow(files: readonly CssFile[]): AuditFinding[] {
  return literalDeclarations(
    files,
    (property) => SHADOW_PROPERTY.test(property),
    DESIGN_RULE_IDS.tokenHardcodedShadow,
    (rule, property, value) => `${rule.selector} hardcodes ${property}: ${value} instead of a shadow token`,
    (value) => /^none$/i.test(value) || zeroOnly(value),
  )
}

function hardcodedFont(files: readonly CssFile[]): AuditFinding[] {
  return literalDeclarations(
    files,
    (property) => property === "font-family",
    DESIGN_RULE_IDS.tokenHardcodedFont,
    (rule, property, value) => `${rule.selector} hardcodes ${property}: ${value} instead of a typography token`,
  )
}

function rootTokenDeclarations(files: readonly CssFile[]): Map<string, TokenDeclaration[]> {
  const byName = new Map<string, TokenDeclaration[]>()
  for (const file of files) {
    for (const rule of file.rules) {
      if (!isRootScope(rule)) continue
      for (const declaration of rule.declarations) {
        if (!declaration.property.startsWith("--")) continue
        const entry: TokenDeclaration = {
          name: declaration.property,
          value: declaration.value.trim(),
          path: file.path,
          line: lineOf(file, declaration.offset),
          offset: declaration.offset,
          theme: rule.theme,
          selector: rule.selector,
        }
        const list = byName.get(entry.name) ?? []
        list.push(entry)
        byName.set(entry.name, list)
      }
    }
  }
  return byName
}

function duplicateTokens(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    const byName = new Map<string, TokenDeclaration[]>()
    for (const rule of file.rules) {
      if (!isRootScope(rule)) continue
      for (const declaration of rule.declarations) {
        if (!declaration.property.startsWith("--")) continue
        const list = byName.get(declaration.property) ?? []
        list.push({
          name: declaration.property,
          value: declaration.value.trim(),
          path: file.path,
          line: lineOf(file, declaration.offset),
          offset: declaration.offset,
          theme: rule.theme,
          selector: rule.selector,
        })
        byName.set(declaration.property, list)
      }
    }
    for (const [name, declarations] of byName) {
      // Theme declarations are intentional overrides, not duplicates.
      const base = declarations.filter((entry) => !entry.theme)
      if (base.length < 2) continue
      const reference = base[0]
      for (const declaration of base.slice(1)) {
        if (declaration.value === reference.value) continue
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.tokenDuplicate,
            path: file.path,
            line: declaration.line,
            message: `token ${name} is declared twice in the same root scope with different values`,
            evidence: [
              `--${name.replace(/^--/, "")} = ${reference.value} (line ${reference.line})`,
              `--${name.replace(/^--/, "")} = ${declaration.value} (line ${declaration.line})`,
            ],
            symbol: name,
          }),
        )
      }
    }
  }
  return findings
}

function driftTokens(files: readonly CssFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const byName = rootTokenDeclarations(files)
  for (const [name, declarations] of byName) {
    const base = declarations.filter((entry) => !entry.theme)
    if (base.length < 2) continue
    const reference = base[0]
    const seenPaths = new Set<string>([reference.path])
    for (const declaration of base.slice(1)) {
      if (declaration.path === reference.path) continue
      if (declaration.value === reference.value) continue
      if (seenPaths.has(declaration.path)) continue
      seenPaths.add(declaration.path)
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.tokenDrift,
          path: declaration.path,
          line: declaration.line,
          message: `token ${name} has competing root values across files`,
          evidence: [
            `${name} = ${reference.value} (${reference.path}:${reference.line})`,
            `${name} = ${declaration.value} (${declaration.path}:${declaration.line})`,
          ],
          symbol: name,
        }),
      )
    }
  }
  return findings
}

export function tokenFindings(files: readonly CssFile[]): AuditFinding[] {
  return [
    ...hardcodedRadius(files),
    ...hardcodedShadow(files),
    ...hardcodedFont(files),
    ...duplicateTokens(files),
    ...driftTokens(files),
  ]
}
