/**
 * Design-domain rule catalogue.
 *
 * One table spells every rule's registry language and scope, so the registry,
 * the detector and the report cannot drift. Rules whose fact the shared asset
 * CSS detectors already prove (`REUSED_DESIGN_RULE_IDS`) are not re-declared
 * here: the domain runs them and names them in the coverage ledger instead.
 *
 * Pure data: no detectors, no filesystem.
 */

import type { DomainRuleDescriptor } from "../contract/domain/types"
import { DESIGN_RULE_IDS, REUSED_DESIGN_RULE_IDS, type DesignRuleDefinition } from "./types"

const RULE_VERSION = "1.0.0"

interface RuleSpec {
  id: string
  zone: DesignRuleDefinition["zone"]
  language: string
  scope: string
}

const RULE_SPECS: readonly RuleSpec[] = [
  { id: DESIGN_RULE_IDS.tokenHardcodedRadius, zone: "tokens", language: "css", scope: "border-radius literals in stylesheets" },
  { id: DESIGN_RULE_IDS.tokenHardcodedShadow, zone: "tokens", language: "css", scope: "box-shadow/text-shadow literals" },
  { id: DESIGN_RULE_IDS.tokenHardcodedFont, zone: "tokens", language: "css", scope: "literal font-family stacks" },
  { id: DESIGN_RULE_IDS.tokenDuplicate, zone: "tokens", language: "css", scope: "a root-scope token declared twice in one file" },
  { id: DESIGN_RULE_IDS.tokenDrift, zone: "tokens", language: "css", scope: "root-scope token with competing values across files" },
  { id: DESIGN_RULE_IDS.typographyHardcodedSize, zone: "typography", language: "css", scope: "literal font-size where typography tokens exist" },
  { id: DESIGN_RULE_IDS.typographyLineHeight, zone: "typography", language: "css", scope: "line-height below the font size" },
  { id: DESIGN_RULE_IDS.typographyLongMeasure, zone: "typography", language: "css", scope: "max-width measure above 90ch" },
  { id: DESIGN_RULE_IDS.typographyInconsistentScale, zone: "typography", language: "css", scope: "font sizes within 1px of each other" },
  { id: DESIGN_RULE_IDS.colorContrast, zone: "color-contrast", language: "css", scope: "foreground/background WCAG AA pairs" },
  { id: DESIGN_RULE_IDS.themeUnpairedForeground, zone: "themes", language: "css", scope: "theme scope with background but no foreground (or the reverse)" },
  { id: DESIGN_RULE_IDS.stateMissingFocusVisible, zone: "interaction-states", language: "css", scope: "hover styles without any focus style" },
  { id: DESIGN_RULE_IDS.stateFocusOutlineRemoved, zone: "interaction-states", language: "css", scope: "focus outline removed without a replacement" },
  { id: DESIGN_RULE_IDS.componentInconsistentVariant, zone: "components", language: "css", scope: "sibling component variants with divergent appearance properties" },
  { id: DESIGN_RULE_IDS.layoutAdHocBreakpoint, zone: "breakpoints", language: "css", scope: "more than four distinct media-query widths" },
  { id: DESIGN_RULE_IDS.layoutRootOverflowHidden, zone: "overflow", language: "css", scope: "overflow: hidden on the root element" },
  { id: DESIGN_RULE_IDS.layoutZIndexExtreme, zone: "z-index", language: "css", scope: "z-index at or beyond 9999 or below zero" },
  { id: DESIGN_RULE_IDS.layoutZIndexScale, zone: "z-index", language: "css", scope: "more than eight distinct z-index values" },
  { id: DESIGN_RULE_IDS.cssIdSelector, zone: "specificity", language: "css", scope: "id selectors in stylesheets" },
  { id: DESIGN_RULE_IDS.cssHighSpecificity, zone: "specificity", language: "css", scope: "selectors with five or more class-level components" },
  { id: DESIGN_RULE_IDS.cssDuplicateDeclaration, zone: "dead-css", language: "css", scope: "competing literal declarations in one block" },
  { id: DESIGN_RULE_IDS.cssRedundantDeclaration, zone: "dead-css", language: "css", scope: "the same declaration repeated in one block" },
  { id: DESIGN_RULE_IDS.cssEmptyRule, zone: "dead-css", language: "css", scope: "style rules with an empty block" },
  { id: DESIGN_RULE_IDS.cssImportantOutsideLayer, zone: "cascade-layers", language: "css", scope: "!important outside every declared @layer" },
  { id: DESIGN_RULE_IDS.visualRegression, zone: "visual-regression", language: "any", scope: "snapshot artifacts that differ from the baseline" },
]

/** Own registry descriptors; every rule is family-scoped to `css` or `any`. */
export const DESIGN_RULES: readonly DomainRuleDescriptor[] = RULE_SPECS.map((spec) => ({
  language: spec.language,
  id: spec.id,
  version: RULE_VERSION,
  scope: spec.scope,
  detector: "deterministic",
  autofixable: false,
  blockingEligible: true,
}))

/** Own rules advertised as FP=0 on the clean domain fixture (proven by tests). */
export const DESIGN_BLOCKING_CHECKS: readonly string[] = DESIGN_RULES.map((rule) => rule.id)

export const DESIGN_OWN_RULE_IDS: ReadonlySet<string> = new Set(Object.values(DESIGN_RULE_IDS))

/** Every rule the domain runs, including the reused asset detectors. */
export const DESIGN_RULE_IDS_ALL: ReadonlySet<string> = new Set([
  ...DESIGN_OWN_RULE_IDS,
  ...Object.values(REUSED_DESIGN_RULE_IDS),
])
