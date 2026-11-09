/**
 * Finding construction for the UI/UX domain.
 *
 * Every detector writes to the same `AuditFinding` contract; this module owns
 * the mapping from a UI rule to severity, confidence and the WCAG prefix that
 * makes a finding actionable without opening the catalog.
 *
 * Pure: no filesystem, no engine.
 */

import { createFinding, type AuditFinding, type FindingConfidence, type FindingSeverity } from "../finding"
import { UI_REPRO, uiRule, type UiRuleId } from "./catalog"
import { evidenceAt, extensionOf, normalizePath, type UiFile } from "./text"

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescript",
  js: "typescript",
  jsx: "typescript",
  mts: "typescript",
  mjs: "typescript",
  cts: "typescript",
  cjs: "typescript",
  html: "html",
  htm: "html",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  json: "json",
  webmanifest: "json",
  vue: "vue",
  svelte: "svelte",
  astro: "astro",
}

/** The audit language label for a UI source file. */
export function uiLanguage(path: string): string {
  return LANGUAGE_BY_EXTENSION[extensionOf(path)] ?? "unknown"
}

/** Severity defaults by rule family: a proven barrier is an error. */
function defaultSeverity(ruleId: string): FindingSeverity {
  if (
    ruleId === "a11y/img-alt-missing" ||
    ruleId === "a11y/form-control-label-missing" ||
    ruleId === "a11y/interactive-no-role" ||
    ruleId === "a11y/click-no-keyboard" ||
    ruleId === "a11y/contrast-insufficient" ||
    ruleId === "a11y/viewport-zoom-disabled" ||
    ruleId === "a11y/aria-hidden-focusable"
  ) {
    return "error"
  }
  if (ruleId.startsWith("i18n/")) return "info"
  if (
    ruleId === "ui/destructive-no-undo" ||
    ruleId === "ui/destructive-styling-missing" ||
    ruleId === "ui/offline-not-handled" ||
    ruleId === "ui/permission-denied-not-handled" ||
    ruleId === "ui/partial-state-missing" ||
    ruleId === "ui/form-no-feedback"
  ) {
    return "info"
  }
  return "warning"
}

/**
 * A finding is `confirmed` only when the source proves the defect by itself.
 * A rule whose evidence can be supplied by a parent, a wrapper or a runtime
 * value is `hypothesis`; the registry and the report both show that difference.
 */
const HYPOTHESIS_RULES: ReadonlySet<string> = new Set([
  "a11y/img-alt-redundant",
  "a11y/heading-order",
  "a11y/table-header-missing",
  "a11y/focus-outline-removed",
  "a11y/skip-link-missing",
  "a11y/icon-button-no-label",
  "a11y/error-identification-missing",
  "a11y/dialog-no-focus-trap",
  "a11y/dialog-no-escape",
  "a11y/dialog-no-focus-return",
  "a11y/autocomplete-missing",
  "a11y/label-for-mismatch",
  "a11y/touch-target-small",
  "a11y/reduced-motion-missing",
  "ui/async-state-missing",
  "ui/loading-blank-screen",
  "ui/error-state-no-retry",
  "ui/empty-state-missing",
  "ui/offline-not-handled",
  "ui/permission-denied-not-handled",
  "ui/partial-state-missing",
  "ui/form-double-submit",
  "ui/form-no-feedback",
  "ui/destructive-no-confirm",
  "ui/destructive-no-undo",
  "ui/destructive-styling-missing",
  "ui/safe-area-missing",
  "ui/fixed-width-overflow",
  "i18n/hardcoded-string",
  "i18n/plural-missing",
  "i18n/hardcoded-date-locale",
  "i18n/hardcoded-number-format",
  "i18n/rtl-physical-property",
  "i18n/rtl-direction-missing",
  "i18n/text-overflow-risk",
])

export interface UiFindingInput {
  ruleId: UiRuleId
  file: UiFile
  line: number
  message: string
  /** The source line/fragment that proves the finding. */
  evidence: string
  confidence?: FindingConfidence
  severity?: FindingSeverity
}

export function uiFinding(input: UiFindingInput): AuditFinding {
  const rule = uiRule(input.ruleId)
  const path = normalizePath(input.file.path)
  return createFinding({
    language: uiLanguage(path),
    ruleId: rule.id,
    ruleVersion: rule.version,
    severity: input.severity ?? defaultSeverity(rule.id),
    confidence: input.confidence ?? (HYPOTHESIS_RULES.has(rule.id) ? "hypothesis" : "confirmed"),
    detector: rule.detector,
    path,
    line: input.line,
    evidence: [evidenceAt(path, input.line, input.evidence)],
    repro: UI_REPRO,
    message: rule.wcag.startsWith("WCAG") ? `[${rule.wcag}] ${input.message}` : input.message,
  })
}
