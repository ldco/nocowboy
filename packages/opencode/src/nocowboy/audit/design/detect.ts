/**
 * The pure design detector.
 *
 * `detect(input)` is a pure function: in-memory stylesheets, markup and
 * screenshot artifacts go in, `AuditFinding[]` plus a coverage ledger come out.
 * The domain reuses the asset CSS detectors for literal colours/spacing,
 * `!important`, z-index and unused selectors/tokens instead of copying them,
 * and owns the checks those detectors cannot express: token drift, typographic
 * scale and measure, WCAG contrast, theme pairing, interaction states, variant
 * consistency, breakpoint/z-index sprawl, selector specificity, cascade layers
 * and visual comparison.
 *
 * Coverage is part of the result: a missing dark theme, an unread font binary
 * or a screenshot without an artifact is named as `unchecked`/`manual`, never
 * rendered as a pass. Findings are hypotheses about intent unless the fact is
 * structural (a contrast ratio, an id selector, a changed screenshot).
 *
 * No filesystem, no browser, no wall clock: the disk adapter is `run.ts`.
 */

import { dedupeFindings, type AuditFinding } from "../finding"
import { scanCssFile } from "../rules/assets/detectors/css"
import { scanCssProject, type CssSource, type CssUsageCorpus } from "../rules/assets/detectors/css-project"
import { architectureFindings } from "./architecture"
import { DESIGN_BLOCKING_CHECKS } from "./catalog"
import { contrastFindings, themeFindings } from "./color"
import { analyzeComponents } from "./components"
import { buildDesignCoverage } from "./coverage"
import { analyzeLayout } from "./layout"
import { isStyleSheet, parseCssFile, type CssFile } from "./parse"
import { compareSnapshots } from "./snapshots"
import { stateCoverage, stateFindings } from "./states"
import { collectTokens, tokenFindings } from "./tokens"
import { typographyFindings } from "./typography"
import type { DesignInput, DesignResult, SourceFile, VisualSnapshot } from "./types"

/** Build the usage corpus from non-stylesheet sources (markup, scripts, inline styles). */
function usageCorpus(files: readonly SourceFile[]): CssUsageCorpus {
  const tokens = new Set<string>()
  const usedTokens = new Set<string>()
  const declaredTokens = new Set<string>()
  for (const file of files) {
    if (isStyleSheet(file.path)) continue
    for (const match of file.source.matchAll(/[A-Za-z_][\w-]*/g)) tokens.add(match[0])
    for (const match of file.source.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) usedTokens.add(match[1])
    for (const match of file.source.matchAll(/(--[A-Za-z0-9_-]+)["']?\s*:/g)) declaredTokens.add(match[1])
    for (const match of file.source.matchAll(/["'](--[A-Za-z0-9_-]+)["']/g)) declaredTokens.add(match[1])
    for (const match of file.source.matchAll(/setProperty\(\s*["'](--[A-Za-z0-9_-]+)["']/g)) declaredTokens.add(match[1])
  }
  return { tokens, usedTokens, declaredTokens }
}

function toSource(file: CssFile): CssSource {
  return { path: file.path, source: file.source, lines: file.lines }
}

function sortFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  return [...findings].sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.line - right.line ||
      left.ruleId.localeCompare(right.ruleId) ||
      left.id.localeCompare(right.id),
  )
}

/**
 * Run the design domain over in-memory sources.
 *
 * A filesystem run supplies `usage`/`corpusAvailable` so the corpus is read
 * once by the shared asset walker; an in-memory caller lets `detect` build it
 * from `files`. Both paths reach the same coverage ledger.
 */
export function detect(input: DesignInput): DesignResult {
  const files = [...input.files].sort((left, right) => left.path.localeCompare(right.path))
  const parsed = files.filter((file) => isStyleSheet(file.path)).map(parseCssFile)
  const snapshots: readonly VisualSnapshot[] = input.snapshots ?? []
  const corpusFiles = files.filter((file) => !isStyleSheet(file.path))
  const corpus = input.usage ?? usageCorpus(files)
  const corpusAvailable = input.corpusAvailable ?? corpusFiles.length > 0

  const reused: AuditFinding[] = []
  for (const file of parsed) {
    reused.push(...scanCssFile({ root: "", path: file.path, source: file.source, lines: file.lines, language: "css" }))
  }
  if (parsed.length > 0 && corpusAvailable) {
    reused.push(...scanCssProject(parsed.map(toSource), corpus))
  }

  const tokens = collectTokens(parsed)
  const contrast = contrastFindings(parsed)
  const states = stateCoverage(parsed)
  const layout = analyzeLayout(parsed)
  const components = analyzeComponents(parsed)
  const visual = compareSnapshots(snapshots)

  const combined = dedupeFindings([
    ...reused,
    ...tokenFindings(parsed),
    ...typographyFindings(parsed),
    ...contrast.findings,
    ...themeFindings(parsed),
    ...stateFindings(parsed),
    ...components.findings,
    ...layout.findings,
    ...architectureFindings(parsed),
    ...visual.findings,
  ])

  const only = input.only && input.only.length > 0 ? new Set(input.only) : undefined
  const findings = sortFindings(only ? combined.filter((finding) => only.has(finding.ruleId)) : combined)

  const coverage = buildDesignCoverage({
    files: parsed,
    tokens,
    contrast: contrast.stats,
    states,
    layout,
    componentFamilies: components.families,
    snapshots: visual,
    corpusAvailable,
    findings,
  })

  return { findings, coverage, blocking: DESIGN_BLOCKING_CHECKS }
}
