/**
 * UI/UX domain runner.
 *
 * It executes every deterministic check once, records which file kind each
 * check examined (a check with no matching file is `empty`, never a clean
 * pass), and joins the injected semantic result and the screenshot artifacts.
 *
 * The result is a separate report section, like the legal and security
 * domains. Its findings are not merged into the main ratchet stream: a UI
 * finding is a UX signal, and a hypothesis must not move a baseline that gates
 * a merge.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadContractTree } from "../contract/files"
import { dedupeFindings, type AuditFinding } from "../finding"
import {
  UI_CATEGORIES,
  UI_MANUAL_CONTROLS,
  UI_REPRO,
  UI_RULE_IDS,
  UI_RULES,
  type UiCategoryId,
  type UiCategory,
  type UiFileKind,
  type UiManualControl,
  type UiRule,
} from "./catalog"
import {
  scanAriaHiddenFocusable,
  scanAriaRoles,
  scanContrast,
  scanEmptyAriaLabel,
  scanFocusOutline,
  scanFormControlLabels,
  scanHeadingOrder,
  scanIconButtonLabel,
  scanImageAlt,
  scanReducedMotion,
  scanRedundantAlt,
  scanSkipLink,
  scanTableHeaders,
} from "./accessibility"
import { scanDestructiveConfirm, scanDestructiveStyling, scanDestructiveUndo } from "./dangerous"
import { scanAutocomplete, scanErrorIdentification, scanFormDoubleSubmit, scanFormFeedback, scanLabelFor } from "./forms"
import { scanDateLocale, scanHardcodedStrings, scanNumberFormat, scanPlurals, scanRtlDirection, scanRtlPhysicalProperties, scanTextOverflow } from "./i18n"
import { scanClickKeyboard, scanDialogEscape, scanDialogFocusReturn, scanDialogFocusTrap, scanInteractiveRole, scanTabindex } from "./keyboard"
import { scanFixedWidth, scanOrientation, scanSafeArea, scanTouchTargets, scanViewportMissing, scanViewportZoom } from "./responsive"
import {
  analyzeScreenshots,
  UI_SCREENSHOT_DIR,
  UI_SCREENSHOT_STATES,
  type UiScreenshotArtifact,
  type UiScreenshotStatus,
} from "./screenshots"
import { analyzeUiSemantics, type UiSemanticAgent, type UiSemanticResult } from "./semantic"
import { scanAsyncState, scanEmptyState, scanErrorRetry, scanLoadingBlank, scanOffline, scanPartialState, scanPermissionDenied } from "./states"
import {
  isDocumentPath,
  isManifestPath,
  isMarkupPath,
  isStylePath,
  lineOf,
  normalizePath,
  unterminatedComment,
  type UiFile,
} from "./text"

/** Extra extensions the UI walker reads beside source and manifests. */
const UI_EXTENSIONS: readonly string[] = [
  "css",
  "scss",
  "sass",
  "less",
  "html",
  "htm",
  "vue",
  "svelte",
  "astro",
  "jsx",
  "webmanifest",
]

interface UiCheck {
  ruleId: string
  run: (files: readonly UiFile[]) => AuditFinding[]
}

const CHECKS: readonly UiCheck[] = [
  { ruleId: UI_RULE_IDS.imgAltMissing, run: scanImageAlt },
  { ruleId: UI_RULE_IDS.imgAltRedundant, run: scanRedundantAlt },
  { ruleId: UI_RULE_IDS.formControlLabelMissing, run: scanFormControlLabels },
  { ruleId: UI_RULE_IDS.ariaLabelEmpty, run: scanEmptyAriaLabel },
  { ruleId: UI_RULE_IDS.ariaRoleInvalid, run: scanAriaRoles },
  { ruleId: UI_RULE_IDS.ariaHiddenFocusable, run: scanAriaHiddenFocusable },
  { ruleId: UI_RULE_IDS.headingOrder, run: scanHeadingOrder },
  { ruleId: UI_RULE_IDS.tableHeaderMissing, run: scanTableHeaders },
  { ruleId: UI_RULE_IDS.contrastInsufficient, run: scanContrast },
  { ruleId: UI_RULE_IDS.focusOutlineRemoved, run: scanFocusOutline },
  { ruleId: UI_RULE_IDS.reducedMotionMissing, run: scanReducedMotion },
  { ruleId: UI_RULE_IDS.skipLinkMissing, run: scanSkipLink },
  { ruleId: UI_RULE_IDS.iconButtonNoLabel, run: scanIconButtonLabel },
  { ruleId: UI_RULE_IDS.interactiveNoRole, run: scanInteractiveRole },
  { ruleId: UI_RULE_IDS.clickNoKeyboard, run: scanClickKeyboard },
  { ruleId: UI_RULE_IDS.positiveTabindex, run: scanTabindex },
  { ruleId: UI_RULE_IDS.dialogNoFocusTrap, run: scanDialogFocusTrap },
  { ruleId: UI_RULE_IDS.dialogNoEscape, run: scanDialogEscape },
  { ruleId: UI_RULE_IDS.dialogNoFocusReturn, run: scanDialogFocusReturn },
  { ruleId: UI_RULE_IDS.asyncStateMissing, run: scanAsyncState },
  { ruleId: UI_RULE_IDS.loadingBlankScreen, run: scanLoadingBlank },
  { ruleId: UI_RULE_IDS.errorStateNoRetry, run: scanErrorRetry },
  { ruleId: UI_RULE_IDS.emptyStateMissing, run: scanEmptyState },
  { ruleId: UI_RULE_IDS.offlineNotHandled, run: scanOffline },
  { ruleId: UI_RULE_IDS.permissionDeniedNotHandled, run: scanPermissionDenied },
  { ruleId: UI_RULE_IDS.partialStateMissing, run: scanPartialState },
  { ruleId: UI_RULE_IDS.autocompleteMissing, run: scanAutocomplete },
  { ruleId: UI_RULE_IDS.labelForMismatch, run: scanLabelFor },
  { ruleId: UI_RULE_IDS.errorIdentificationMissing, run: scanErrorIdentification },
  { ruleId: UI_RULE_IDS.formDoubleSubmit, run: scanFormDoubleSubmit },
  { ruleId: UI_RULE_IDS.formNoFeedback, run: scanFormFeedback },
  { ruleId: UI_RULE_IDS.destructiveNoConfirm, run: scanDestructiveConfirm },
  { ruleId: UI_RULE_IDS.destructiveNoUndo, run: scanDestructiveUndo },
  { ruleId: UI_RULE_IDS.destructiveStylingMissing, run: scanDestructiveStyling },
  { ruleId: UI_RULE_IDS.viewportZoomDisabled, run: scanViewportZoom },
  { ruleId: UI_RULE_IDS.viewportMissing, run: scanViewportMissing },
  { ruleId: UI_RULE_IDS.touchTargetSmall, run: scanTouchTargets },
  { ruleId: UI_RULE_IDS.safeAreaMissing, run: scanSafeArea },
  { ruleId: UI_RULE_IDS.fixedWidthOverflow, run: scanFixedWidth },
  { ruleId: UI_RULE_IDS.orientationLocked, run: scanOrientation },
  { ruleId: UI_RULE_IDS.hardcodedString, run: scanHardcodedStrings },
  { ruleId: UI_RULE_IDS.pluralMissing, run: scanPlurals },
  { ruleId: UI_RULE_IDS.hardcodedDateLocale, run: scanDateLocale },
  { ruleId: UI_RULE_IDS.hardcodedNumberFormat, run: scanNumberFormat },
  { ruleId: UI_RULE_IDS.rtlPhysicalProperty, run: scanRtlPhysicalProperties },
  { ruleId: UI_RULE_IDS.rtlDirectionMissing, run: scanRtlDirection },
  { ruleId: UI_RULE_IDS.textOverflowRisk, run: scanTextOverflow },
]

export interface UiAttestation {
  controlId: string
  witness: string
  date: string
  reference: string
}

export interface UiRejectedAttestation {
  controlId: string
  reason: string
}

export interface UiCheckCoverage {
  ruleId: string
  category: UiCategoryId
  wcag: string
  status: "checked" | "empty" | "unchecked"
  files: number
  findings: number
  reason?: string
}

export interface UiControlStatus {
  id: string
  title: string
  wcag: string
  status: "checked" | "unchecked"
  reason?: string
  attestation?: UiAttestation
}

export interface UiCategoryReport {
  id: UiCategoryId
  title: string
  wcag: string
  checks: readonly string[]
  manual: readonly string[]
  findings: number
  status: "checked" | "unchecked"
  reason?: string
}

export interface UiUncheckedZone {
  id: string
  reason: string
}

export interface UiResult {
  findings: AuditFinding[]
  checks: UiCheckCoverage[]
  categories: UiCategoryReport[]
  screenshots: UiScreenshotStatus[]
  controls: UiControlStatus[]
  rejectedAttestations: UiRejectedAttestation[]
  unchecked: UiUncheckedZone[]
  blocking: readonly string[]
  semantic?: UiSemanticResult
  stats: {
    files: number
    markup: number
    style: number
    document: number
    manifest: number
    findings: number
    checkedCategories: number
    uncheckedCategories: number
  }
}

export interface UiScanOptions {
  screenshots?: readonly UiScreenshotArtifact[]
  /** File-existence probe for the screenshot artifacts; defaults to the real fs. */
  screenshotExists?: (path: string) => boolean
  attestations?: readonly UiAttestation[]
  /** The already-run semantic result; absent means the pass did not run. */
  semanticResult?: UiSemanticResult
}

export interface UiAuditOptions extends UiScanOptions {
  /** Injected model seam. Omitted means the semantic pass is `unchecked`. */
  semanticAgent?: UiSemanticAgent
  semanticSubsystem?: string
  /** Restrict the walk to these repository-relative paths. */
  files?: readonly string[]
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function parseIsoDate(value: string): number | undefined {
  const match = ISO_DATE.exec(value)
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined
  return date.getTime()
}

/** A control attestation is valid only with a witness, a real past date and a reference. */
export function uiAttestationProblem(attestation: UiAttestation, now = Date.now()): string | undefined {
  if (!text(attestation.controlId)) return "attestation requires a controlId"
  if (!text(attestation.witness)) return "attestation requires a witness"
  const date = text(attestation.date)
  if (!ISO_DATE.test(date)) return "attestation date must be YYYY-MM-DD"
  const parsed = parseIsoDate(date)
  if (parsed === undefined) return "attestation date is not a real calendar date"
  if (parsed > now) return "attestation date cannot be in the future"
  if (!text(attestation.reference)) return "attestation requires a reference"
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/** Parse a trust-boundary attestation payload (array or `{ attestations: [...] }`). */
export function parseUiAttestations(value: unknown): UiAttestation[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.attestations)
      ? value.attestations
      : undefined
  if (!list) throw new Error('UI attestations must be an array or an object with an "attestations" array')
  return list.map((item, index) => {
    if (!isRecord(item)) throw new Error(`UI attestation ${index} must be an object`)
    const attestation: UiAttestation = {
      controlId: text(item.controlId),
      witness: text(item.witness),
      date: text(item.date),
      reference: text(item.reference),
    }
    const problem = uiAttestationProblem(attestation)
    if (problem) throw new Error(`UI attestation ${index} (${attestation.controlId || "unknown"}): ${problem}`)
    return attestation
  })
}

/** Parse the JSON text a CLI flag or a report option carries at the trust boundary. */
export function parseUiAttestationText(source: string): UiAttestation[] {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`UI attestations are not valid JSON: ${reason}`)
  }
  return parseUiAttestations(value)
}

function buildControls(attestations: readonly UiAttestation[]): { controls: UiControlStatus[]; rejected: UiRejectedAttestation[] } {
  const known = new Map<string, UiManualControl>(UI_MANUAL_CONTROLS.map((control) => [control.id, control]))
  const applied = new Map<string, UiAttestation>()
  const rejected: UiRejectedAttestation[] = []
  for (const attestation of attestations) {
    const controlId = text(attestation.controlId)
    if (!known.has(controlId)) {
      rejected.push({ controlId, reason: "unknown manual control id" })
      continue
    }
    if (applied.has(controlId)) {
      rejected.push({ controlId, reason: "duplicate attestation; the first one is used" })
      continue
    }
    const problem = uiAttestationProblem(attestation)
    if (problem) {
      rejected.push({ controlId, reason: problem })
      continue
    }
    applied.set(controlId, { ...attestation, controlId })
  }
  const controls = UI_MANUAL_CONTROLS.map((control): UiControlStatus => {
    const attestation = applied.get(control.id)
    if (attestation) return { id: control.id, title: control.title, wcag: control.wcag, status: "checked", attestation }
    return {
      id: control.id,
      title: control.title,
      wcag: control.wcag,
      status: "unchecked",
      reason: "no attestation: witness, date and reference are required",
    }
  })
  return { controls, rejected }
}

function kindCount(files: readonly UiFile[], kind: UiFileKind): number {
  switch (kind) {
    case "markup":
      return files.filter((file) => isMarkupPath(file.path)).length
    case "style":
      return files.filter((file) => isStylePath(file.path)).length
    case "document":
      return files.filter((file) => isDocumentPath(file.path)).length
    case "manifest":
      return files.filter((file) => isManifestPath(file.path)).length
  }
}

function semanticCoverage(rule: UiRule, result: UiSemanticResult | undefined, markup: number): UiCheckCoverage {
  if (!result) {
    return {
      ruleId: rule.id,
      category: rule.category,
      wcag: rule.wcag,
      status: "unchecked",
      files: markup,
      findings: 0,
      reason: "semantic pass not run: no model agent was injected",
    }
  }
  if (!result.checked) {
    return {
      ruleId: rule.id,
      category: rule.category,
      wcag: rule.wcag,
      status: "unchecked",
      files: markup,
      findings: 0,
      reason: result.reason || "semantic pass did not complete",
    }
  }
  return {
    ruleId: rule.id,
    category: rule.category,
    wcag: rule.wcag,
    status: markup > 0 ? "checked" : "empty",
    files: markup,
    findings: result.findings.filter((finding) => finding.ruleId === rule.id).length,
  }
}

function buildCategories(checks: readonly UiCheckCoverage[]): UiCategoryReport[] {
  return UI_CATEGORIES.map((category: UiCategory) => {
    const own = checks.filter((check) => check.category === category.id)
    const checked = own.some((check) => check.status === "checked")
    const reason =
      !checked && own.length > 0
        ? `no file of the required kind; checks: ${own.map((check) => `${check.ruleId} (${check.reason ?? check.status})`).join(", ")}`
        : !checked
          ? "the semantic pass did not run"
          : undefined
    return {
      id: category.id,
      title: category.title,
      wcag: category.wcag,
      checks: category.checks.length > 0 ? category.checks : own.map((check) => check.ruleId),
      manual: category.manual,
      findings: own.reduce((sum, check) => sum + check.findings, 0),
      status: checked ? "checked" : "unchecked",
      ...(reason ? { reason } : {}),
    }
  })
}

/** Analyze in-memory files: the test and corpus seam. */
export function analyzeUiFiles(files: readonly UiFile[], options: UiScanOptions = {}): UiResult {
  const normalized: UiFile[] = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const findings: AuditFinding[] = [...(options.semanticResult?.findings ?? [])]
  const checks: UiCheckCoverage[] = []
  const markup = kindCount(normalized, "markup")
  for (const check of CHECKS) {
    const rule = UI_RULES.find((entry) => entry.id === check.ruleId)
    if (!rule) throw new Error(`UI rule ${check.ruleId} has no catalog entry`)
    const output = check.run(normalized)
    findings.push(...output)
    const filesOfKind = kindCount(normalized, rule.kind)
    checks.push({
      ruleId: rule.id,
      category: rule.category,
      wcag: rule.wcag,
      status: filesOfKind > 0 ? "checked" : "empty",
      files: filesOfKind,
      findings: output.length,
    })
  }
  for (const rule of UI_RULES.filter((entry) => entry.detector === "semantic")) {
    checks.push(semanticCoverage(rule, options.semanticResult, markup))
  }
  const unique = dedupeFindings(findings).sort(
    (left, right) => left.ruleId.localeCompare(right.ruleId) || left.path.localeCompare(right.path) || left.line - right.line,
  )
  const { controls, rejected } = buildControls(options.attestations ?? [])
  const categories = buildCategories(checks)
  const screenshots = analyzeScreenshots(options.screenshots ?? [], options.screenshotExists)
  const unchecked: UiUncheckedZone[] = []
  for (const check of checks) {
    if (check.status === "checked") continue
    const rule = UI_RULES.find((entry) => entry.id === check.ruleId)
    unchecked.push({
      id: check.ruleId,
      reason:
        check.reason ??
        (check.status === "empty"
          ? `no ${rule?.kind ?? "matching"} file was found, so the rule had nothing to examine`
          : "not checked"),
    })
  }
  for (const file of normalized) {
    if (!isMarkupPath(file.path) && !isStylePath(file.path)) continue
    const span = unterminatedComment(file.source)
    if (!span) continue
    // Masking blanks everything after an unterminated comment; the file is
    // named as an unchecked zone instead of being read as clean.
    unchecked.push({
      id: `comment:${file.path}`,
      reason: `unterminated comment from line ${lineOf(file.source, span.start)}: the source after it is not scanned`,
    })
  }
  for (const shot of screenshots) {
    if (shot.status === "unchecked") unchecked.push({ id: `screenshot:${shot.state}`, reason: shot.reason ?? "no artifact" })
  }
  for (const control of controls) {
    if (control.status === "unchecked") {
      unchecked.push({ id: `manual:${control.id}`, reason: control.reason ?? "requires attestation" })
    }
  }
  return {
    findings: unique,
    checks,
    categories,
    screenshots,
    controls,
    rejectedAttestations: rejected,
    unchecked,
    blocking: UI_RULES.filter((rule) => rule.blockingEligible === true).map((rule) => rule.id),
    ...(options.semanticResult ? { semantic: options.semanticResult } : {}),
    stats: {
      files: normalized.length,
      markup,
      style: kindCount(normalized, "style"),
      document: kindCount(normalized, "document"),
      manifest: kindCount(normalized, "manifest"),
      findings: unique.length,
      checkedCategories: categories.filter((category) => category.status === "checked").length,
      uncheckedCategories: categories.filter((category) => category.status === "unchecked").length,
    },
  }
}

/** Read the repository tree (markup, styles, HTML documents, manifests) and analyze it. */
export async function runUiAudit(root: string, options: UiAuditOptions = {}): Promise<UiResult> {
  const tree = loadContractTree(root, { extraExtensions: UI_EXTENSIONS })
  const filter = options.files ? new Set(options.files.map(normalizePath)) : undefined
  const files: UiFile[] = tree.files
    .filter((file) => (filter ? filter.has(file.path) : true))
    .map((file) => ({ path: file.path, source: file.source }))
  const directory = `${UI_SCREENSHOT_DIR.replace(/\\/g, "/")}/`
  const discovered = tree.paths
    .filter((path) => path.startsWith(directory))
    .filter((path) => /\.(?:png|jpe?g|webp|avif)$/i.test(path))
    .flatMap((path) => {
      const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
      const state = UI_SCREENSHOT_STATES.find(
        (candidate) => base === `${candidate}.png` || base.startsWith(`${candidate}-`) || base.startsWith(`${candidate}_`),
      )
      return state ? [{ state, path } satisfies UiScreenshotArtifact] : []
    })
  const screenshots = options.screenshots ?? discovered
  const markupFiles = files.filter((file) => isMarkupPath(file.path))
  const semanticResult = options.semanticAgent
    ? await analyzeUiSemantics(markupFiles, options.semanticAgent, options.semanticSubsystem ?? "ui")
    : options.semanticResult
  const result = analyzeUiFiles(files, {
    ...(options.attestations ? { attestations: options.attestations } : {}),
    screenshots,
    screenshotExists:
      options.screenshotExists ?? ((path: string) => existsSync(join(root, path))),
    ...(semanticResult ? { semanticResult } : {}),
  })
  return { ...result, semantic: semanticResult ?? result.semantic }
}

export { UI_REPRO }
