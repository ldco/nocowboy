/**
 * Component consistency rule.
 *
 * A design system expresses variants as classes that share a base name
 * (`.btn`, `.btn-primary`, `.btn-secondary`). When two or more variants set the
 * same appearance property and one sibling does not, the family is inconsistent:
 * the missing variant silently inherits a different surface.
 *
 * Only appearance properties are compared, and the verdict is a hypothesis: a
 * deliberately transparent "ghost" variant is a valid design, but the audit
 * cannot read intent, so it names the asymmetry instead of hiding it.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS } from "./types"
import { designFinding } from "./emit"
import { selectorClasses, selectorList, type CssFile, type CssRule } from "./parse"

/** Appearance property -> normalized family. Non-visual declarations are ignored. */
const APPEARANCE: ReadonlyMap<string, string> = new Map([
  ["background", "background"],
  ["background-color", "background"],
  ["background-image", "background"],
  ["color", "color"],
  ["border", "border"],
  ["border-color", "border"],
  ["border-width", "border"],
  ["border-style", "border"],
  ["box-shadow", "shadow"],
  ["text-shadow", "shadow"],
  ["opacity", "opacity"],
])

interface ClassUse {
  properties: Set<string>
  file: CssFile
  firstRule: CssRule
}

function classesOf(selector: string): string[] {
  const names = new Set<string>()
  for (const entry of selectorList(selector)) {
    for (const name of selectorClasses(entry)) names.add(name)
  }
  return [...names]
}

function collectClasses(files: readonly CssFile[]): Map<string, ClassUse> {
  const classes = new Map<string, ClassUse>()
  for (const file of files) {
    for (const rule of file.rules) {
      if (rule.kind !== "style") continue
      const names = classesOf(rule.selector)
      if (names.length === 0) continue
      for (const name of names) {
        let entry = classes.get(name)
        if (!entry) {
          entry = { properties: new Set(), file, firstRule: rule }
          classes.set(name, entry)
        }
        for (const declaration of rule.declarations) {
          const normalized = APPEARANCE.get(declaration.property)
          if (normalized) entry.properties.add(normalized)
        }
      }
    }
  }
  return classes
}

function baseClass(name: string, classes: ReadonlySet<string>): string | undefined {
  let best: string | undefined
  for (const candidate of classes) {
    if (candidate === name) continue
    if (!name.startsWith(`${candidate}-`) && !name.startsWith(`${candidate}__`) && !name.startsWith(`${candidate}--`)) continue
    if (best === undefined || candidate.length > best.length) best = candidate
  }
  return best
}

interface ComponentAnalysis {
  findings: AuditFinding[]
  /** Base classes that at least one modifier extends. */
  families: number
}

function groupByBase(classes: ReadonlyMap<string, ClassUse>): Map<string, string[]> {
  const known = new Set(classes.keys())
  const byBase = new Map<string, string[]>()
  for (const name of known) {
    const base = baseClass(name, known)
    if (!base) continue
    const list = byBase.get(base) ?? []
    list.push(name)
    byBase.set(base, list)
  }
  return byBase
}

function propertyGaps(
  base: string,
  modifiers: readonly string[],
  property: string,
  classes: ReadonlyMap<string, ClassUse>,
): AuditFinding[] {
  const withProperty = modifiers.filter((modifier) => classes.get(modifier)?.properties.has(property))
  if (withProperty.length < 2 || withProperty.length === modifiers.length) return []
  const findings: AuditFinding[] = []
  for (const modifier of modifiers) {
    if (withProperty.includes(modifier)) continue
    const entry = classes.get(modifier)
    if (!entry) continue
    findings.push(
      designFinding({
        ruleId: DESIGN_RULE_IDS.componentInconsistentVariant,
        path: entry.file.path,
        line: entry.file.lines.at(entry.firstRule.selectorStart),
        message: `variant .${modifier} does not set ${property}, unlike sibling variants of .${base}`,
        evidence: [
          `.${modifier} (${entry.file.path})`,
          `siblings setting ${property}: ${withProperty.map((name) => `.${name}`).join(", ")}`,
        ],
        symbol: `${base}:${modifier}:${property}`,
      }),
    )
  }
  return findings
}

export function analyzeComponents(files: readonly CssFile[]): ComponentAnalysis {
  const classes = collectClasses(files)
  const byBase = groupByBase(classes)
  const findings: AuditFinding[] = []
  for (const [base, modifiers] of byBase) {
    if (modifiers.length < 2) continue
    const properties = new Set<string>()
    for (const modifier of modifiers) for (const property of classes.get(modifier)?.properties ?? []) properties.add(property)
    for (const property of properties) findings.push(...propertyGaps(base, modifiers, property, classes))
  }
  return { findings, families: byBase.size }
}
