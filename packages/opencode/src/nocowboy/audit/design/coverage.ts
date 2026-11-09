/**
 * The design coverage ledger.
 *
 * Every zone the domain claims is a row. A row is `checked` only when the
 * surface exists and the pass examined it; a missing dark theme, a token layer
 * that was never declared, an unread font binary or a screenshot without an
 * artifact is `unchecked`/`manual` with a reason. The ledger is part of the
 * result, not a footnote, so a silent zone can never be mistaken for a clean one.
 */

import type { AuditFinding } from "../finding"
import {
  DESIGN_RULE_IDS,
  REUSED_DESIGN_RULE_IDS,
  type DesignCoverage,
  type DesignCoverageEntry,
  type DesignCoverageStatus,
  type DesignZoneId,
  type DesignZoneSpec,
} from "./types"
import type { CssFile } from "./parse"
import type { TokenDeclaration } from "./tokens"
import { semanticTokenNames } from "./color"
import { type StateCoverage, hasStateSelector, missingStateFamilies } from "./states"
import type { VisualCompareResult } from "./snapshots"

export const DESIGN_ZONES: readonly DesignZoneSpec[] = [
  {
    id: "tokens",
    title: "Design tokens",
    checks: [
      REUSED_DESIGN_RULE_IDS.hardcodedColor,
      REUSED_DESIGN_RULE_IDS.magicSpacing,
      REUSED_DESIGN_RULE_IDS.undefinedToken,
      DESIGN_RULE_IDS.tokenHardcodedRadius,
      DESIGN_RULE_IDS.tokenHardcodedShadow,
      DESIGN_RULE_IDS.tokenHardcodedFont,
      DESIGN_RULE_IDS.tokenDuplicate,
      DESIGN_RULE_IDS.tokenDrift,
    ],
  },
  {
    id: "typography",
    title: "Typography",
    checks: [
      DESIGN_RULE_IDS.typographyHardcodedSize,
      DESIGN_RULE_IDS.typographyLineHeight,
      DESIGN_RULE_IDS.typographyLongMeasure,
      DESIGN_RULE_IDS.typographyInconsistentScale,
    ],
  },
  { id: "color-contrast", title: "Colour contrast", checks: [DESIGN_RULE_IDS.colorContrast] },
  { id: "themes", title: "Dark mode and themes", checks: [DESIGN_RULE_IDS.themeUnpairedForeground] },
  { id: "semantic-colors", title: "Semantic colour vocabulary", checks: [] },
  {
    id: "interaction-states",
    title: "Interaction states",
    checks: [DESIGN_RULE_IDS.stateMissingFocusVisible, DESIGN_RULE_IDS.stateFocusOutlineRemoved],
  },
  { id: "components", title: "Component variants", checks: [DESIGN_RULE_IDS.componentInconsistentVariant] },
  { id: "breakpoints", title: "Responsive breakpoints", checks: [DESIGN_RULE_IDS.layoutAdHocBreakpoint] },
  { id: "overflow", title: "Overflow containment", checks: [DESIGN_RULE_IDS.layoutRootOverflowHidden] },
  {
    id: "z-index",
    title: "Stacking order",
    checks: [REUSED_DESIGN_RULE_IDS.zIndex, DESIGN_RULE_IDS.layoutZIndexExtreme, DESIGN_RULE_IDS.layoutZIndexScale],
  },
  {
    id: "specificity",
    title: "Selector specificity",
    checks: [DESIGN_RULE_IDS.cssIdSelector, DESIGN_RULE_IDS.cssHighSpecificity],
  },
  {
    id: "cascade-layers",
    title: "Cascade layers",
    checks: [REUSED_DESIGN_RULE_IDS.important, DESIGN_RULE_IDS.cssImportantOutsideLayer],
  },
  {
    id: "dead-css",
    title: "Dead CSS and declarations",
    checks: [
      REUSED_DESIGN_RULE_IDS.unusedSelector,
      DESIGN_RULE_IDS.cssEmptyRule,
      DESIGN_RULE_IDS.cssDuplicateDeclaration,
      DESIGN_RULE_IDS.cssRedundantDeclaration,
    ],
  },
  { id: "visual-regression", title: "Visual regressions", checks: [DESIGN_RULE_IDS.visualRegression] },
  { id: "font-performance", title: "Font delivery", checks: [] },
]

const ZONE_BY_RULE: ReadonlyMap<string, DesignZoneId> = new Map(
  DESIGN_ZONES.flatMap((zone) => zone.checks.map((check) => [check, zone.id] as const)),
)

export function zoneForDesignRule(ruleId: string): DesignZoneId | undefined {
  return ZONE_BY_RULE.get(ruleId)
}

const TYPOGRAPHY_PROPERTIES: ReadonlySet<string> = new Set(["font-size", "font-family", "line-height", "letter-spacing"])

function filesWith(files: readonly CssFile[], predicate: (file: CssFile) => boolean): number {
  return files.filter(predicate).length
}

function hasClassSelector(file: CssFile): boolean {
  return file.rules.some((rule) => rule.kind === "style" && /\.-?[A-Za-z_][\w-]*/.test(rule.selector))
}

function hasColorPair(file: CssFile): boolean {
  return file.rules.some((rule) => {
    if (rule.kind !== "style") return false
    const hasForeground = rule.declarations.some((declaration) => declaration.property === "color")
    const hasBackground = rule.declarations.some(
      (declaration) => declaration.property === "background" || declaration.property === "background-color",
    )
    return hasForeground && hasBackground
  })
}

interface DesignCoverageInput {
  files: readonly CssFile[]
  tokens: readonly TokenDeclaration[]
  contrast: { resolved: number; unresolved: number }
  states: StateCoverage
  layout: { breakpoints: number; breakpointFiles: number; zIndexDeclarations: number; zIndexFiles: number }
  componentFamilies: number
  snapshots: VisualCompareResult
  corpusAvailable: boolean
  findings: readonly AuditFinding[]
}

export function buildDesignCoverage(input: DesignCoverageInput): DesignCoverage {
  const cssFiles = input.files
  const hasCss = cssFiles.length > 0
  const semantic = semanticTokenNames(input.tokens)
  const typographyFiles = filesWith(cssFiles, (file) =>
    file.rules.some(
      (rule) => rule.kind === "style" && rule.declarations.some((declaration) => TYPOGRAPHY_PROPERTIES.has(declaration.property)),
    ),
  )
  const themeFiles = filesWith(cssFiles, (file) => file.themeScopes.length > 0 || file.rules.some((rule) => rule.theme))
  const semanticFiles = filesWith(cssFiles, (file) => {
    const fileTokens = input.tokens.filter((token) => token.path === file.path)
    return semanticTokenNames(fileTokens).length > 0
  })
  const stateFiles = filesWith(cssFiles, hasStateSelector)
  const componentFiles = filesWith(cssFiles, hasClassSelector)
  const contrastFiles = filesWith(cssFiles, hasColorPair)
  const layerFiles = filesWith(cssFiles, (file) => file.layers.length > 0)
  const tokenFiles = new Set(input.tokens.map((token) => token.path)).size
  const missingStates = missingStateFamilies(input.states)

  const counts = new Map<DesignZoneId, number>()
  for (const finding of input.findings) {
    const zone = zoneForDesignRule(finding.ruleId)
    if (!zone) continue
    counts.set(zone, (counts.get(zone) ?? 0) + 1)
  }

  const entries: DesignCoverageEntry[] = DESIGN_ZONES.map((zone) => {
    let status: DesignCoverageStatus = "checked"
    let files = 0
    let detail: string | undefined

    switch (zone.id) {
      case "tokens":
        files = tokenFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (input.tokens.length === 0) {
          status = "unchecked"
          detail = "no design tokens declared"
        }
        break
      case "typography":
        files = typographyFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (typographyFiles === 0) {
          status = "unchecked"
          detail = "no typography declarations"
        }
        break
      case "color-contrast":
        files = contrastFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (input.contrast.resolved === 0) {
          status = "unchecked"
          detail =
            input.contrast.unresolved > 0
              ? `${input.contrast.unresolved} colour pair(s) use unresolved variables`
              : "no foreground/background pair with literal or resolvable colours"
        }
        break
      case "themes":
        files = themeFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (themeFiles === 0) {
          status = "unchecked"
          detail = "no dark theme scope (@media prefers-color-scheme / [data-theme=dark]) declared"
        }
        break
      case "semantic-colors":
        files = semanticFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (semantic.length === 0) {
          status = "unchecked"
          detail = "no semantic colour tokens (bg/text/primary/danger/success/…)"
        }
        break
      case "interaction-states":
        files = stateFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (missingStates.length > 0) {
          status = "unchecked"
          detail = `missing interaction states: ${missingStates.join(", ")}`
        }
        break
      case "components":
        files = componentFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (input.componentFamilies === 0) {
          status = "unchecked"
          detail = "no component classes with variants detected"
        }
        break
      case "breakpoints":
        files = input.layout.breakpointFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (input.layout.breakpoints === 0) {
          status = "unchecked"
          detail = "no responsive width breakpoints declared"
        }
        break
      case "overflow":
        files = cssFiles.length
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        }
        break
      case "z-index":
        files = input.layout.zIndexFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (input.layout.zIndexDeclarations === 0) {
          status = "unchecked"
          detail = "no z-index declarations"
        }
        break
      case "specificity":
        files = cssFiles.length
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        }
        break
      case "cascade-layers":
        files = layerFiles
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (layerFiles === 0) {
          status = "unchecked"
          detail = "no cascade layers (@layer) in scope; unlayered cascade order is not validated"
        }
        break
      case "dead-css":
        files = input.corpusAvailable ? cssFiles.length : 0
        if (!hasCss) {
          status = "empty"
          detail = "no stylesheets in scope"
        } else if (!input.corpusAvailable) {
          status = "unchecked"
          detail = "no markup/source usage corpus; unused selectors and tokens are not provable"
        }
        break
      case "visual-regression":
        files = input.snapshots.compared
        if (input.snapshots.compared > 0) break
        status = "unchecked"
        detail =
          input.snapshots.snapshots > 0
            ? "no snapshot pair has both baseline and current artifacts"
            : "no screenshot artifacts supplied"
        break
      case "font-performance":
        files = 0
        status = "manual"
        detail = "binary font assets are not read by the deterministic source pass; size and subsetting need an attestation"
        break
    }

    return {
      id: zone.id,
      title: zone.title,
      status,
      files,
      findings: counts.get(zone.id) ?? 0,
      checks: zone.checks,
      ...(status !== "checked" && detail ? { reason: detail } : {}),
    }
  })

  const checked = entries.filter((entry) => entry.status === "checked").map((entry) => entry.id)
  const unchecked = entries.filter((entry) => entry.status === "unchecked").map((entry) => entry.id)
  const empty = entries.filter((entry) => entry.status === "empty").map((entry) => entry.id)

  return {
    entries,
    checked,
    unchecked,
    empty,
    uncoveredVisuals: input.snapshots.uncovered,
    files: cssFiles.length,
    findings: input.findings.filter((finding) => zoneForDesignRule(finding.ruleId) !== undefined).length,
  }
}
