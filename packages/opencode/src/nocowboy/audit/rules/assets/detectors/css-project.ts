/**
 * Project-level CSS rules.
 *
 * Tokens and selector usage need the whole tree, not one file: a token declared
 * in CSS and referenced nowhere, a selector no markup names. Both are hypotheses
 * because dynamic class names and runtime `setProperty` calls cannot be proved
 * absent — the usage corpus is a conservative superset.
 */

import type { AuditFinding } from "../../../finding"
import { assetFinding, emit, matches, type LineIndex, type ScanContext } from "./shared"

const CUSTOM_PROPERTY_DECLARATION = /(?:^|[\n{;])\s*(--[A-Za-z0-9_-]+)\s*:/g
const CUSTOM_PROPERTY_USE = /var\(\s*(--[A-Za-z0-9_-]+)/g

/**
 * Vendor prefixes provided at runtime, not declared by this tree. Kobalte sets
 * `--kb-accordion-content-height` and friends from component state.
 */
const EXTERNAL_TOKEN_PREFIXES: readonly string[] = ["--kb-"]

export interface CssSource {
  path: string
  source: string
  lines: LineIndex
}

export interface CssUsageCorpus {
  /** Every word token used by markup/source code, for selector usage. */
  tokens: ReadonlySet<string>
  /** Every custom property referenced through `var(--x)` by any scanned file. */
  usedTokens: ReadonlySet<string>
  /** Custom properties declared outside CSS: inline styles, `setProperty`, scripts. */
  declaredTokens: ReadonlySet<string>
}

interface Declaration {
  path: string
  offset: number
  lines: LineIndex
}

function selectorNames(source: string): Array<{ name: string; offset: number }> {
  const out: Array<{ name: string; offset: number }> = []
  for (const match of matches(source, /(?:^|[\s,>+~(])\.([A-Za-z_-][\w-]*)/g)) {
    out.push({ name: match[1], offset: match.index + match[0].indexOf(".") })
  }
  for (const match of matches(source, /(?:^|[\s,>+~])#(?![0-9a-fA-F]{3,8}\b)([A-Za-z_-][\w-]*)/g)) {
    out.push({ name: match[1], offset: match.index + match[0].indexOf("#") })
  }
  for (const match of matches(source, /\[data-(?:component|slot)\s*=\s*["']?([A-Za-z0-9_-]+)["']?\]/g)) {
    out.push({ name: match[1], offset: match.index })
  }
  return out
}

function collectDeclarations(project: readonly CssSource[]): {
  declared: Map<string, Declaration>
  perFile: Map<string, number>
} {
  const declared = new Map<string, Declaration>()
  const perFile = new Map<string, number>()
  for (const file of project) {
    const declarations = matches(file.source, CUSTOM_PROPERTY_DECLARATION)
    perFile.set(file.path, declarations.length)
    for (const match of declarations) {
      if (!declared.has(match[1])) {
        declared.set(match[1], { path: file.path, offset: match.index, lines: file.lines })
      }
    }
  }
  return { declared, perFile }
}

function cssUsages(project: readonly CssSource[]): Set<string> {
  const used = new Set<string>()
  for (const file of project) {
    for (const match of matches(file.source, CUSTOM_PROPERTY_USE)) used.add(match[1])
  }
  return used
}

function unusedTokenFindings(
  declared: ReadonlyMap<string, Declaration>,
  perFile: ReadonlyMap<string, number>,
  corpus: CssUsageCorpus,
  usedInCss: ReadonlySet<string>,
): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const [name, declaration] of declared) {
    // A palette/theme file is a public design vocabulary: its tokens are
    // consumed by generated CSS and downstream apps, not only by this tree.
    if ((perFile.get(declaration.path) ?? 0) > 50) continue
    if (corpus.usedTokens.has(name) || usedInCss.has(name)) continue
    findings.push(
      assetFinding({
        ruleId: "asset/css-unused-token",
        language: "css",
        path: declaration.path,
        line: declaration.lines.at(declaration.offset),
        message: `design token ${name} is declared but never referenced`,
        evidence: [`declared at ${declaration.path}`],
        symbol: name,
      }),
    )
  }
  return findings
}

function undefinedTokenFindings(
  project: readonly CssSource[],
  declared: ReadonlyMap<string, Declaration>,
  corpus: CssUsageCorpus,
): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of project) {
    for (const match of matches(file.source, CUSTOM_PROPERTY_USE)) {
      const name = match[1]
      if (EXTERNAL_TOKEN_PREFIXES.some((prefix) => name.startsWith(prefix))) continue
      if (declared.has(name) || corpus.declaredTokens.has(name)) continue
      findings.push(
        assetFinding({
          ruleId: "asset/css-undefined-token",
          language: "css",
          path: file.path,
          line: file.lines.at(match.index),
          message: `var(${name}) references a token that no CSS file declares`,
          evidence: [`var(${name})`],
          symbol: name,
        }),
      )
    }
  }
  return findings
}

function unusedSelectorFindings(project: readonly CssSource[], corpus: CssUsageCorpus): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of project) {
    const context: ScanContext = { root: "", path: file.path, source: file.source, lines: file.lines, language: "css" }
    const seen = new Set<string>()
    for (const selector of selectorNames(file.source)) {
      if (seen.has(selector.name) || corpus.tokens.has(selector.name)) continue
      seen.add(selector.name)
      findings.push(
        emit(
          context,
          "asset/css-unused-selector",
          selector.offset,
          `selector ${selector.name} is not referenced by any scanned markup or source file`,
          [selector.name],
          selector.name,
        ),
      )
    }
  }
  return findings
}

export function scanCssProject(project: readonly CssSource[], corpus: CssUsageCorpus): AuditFinding[] {
  const { declared, perFile } = collectDeclarations(project)
  return [
    ...unusedTokenFindings(declared, perFile, corpus, cssUsages(project)),
    ...undefinedTokenFindings(project, declared, corpus),
    ...unusedSelectorFindings(project, corpus),
  ]
}
