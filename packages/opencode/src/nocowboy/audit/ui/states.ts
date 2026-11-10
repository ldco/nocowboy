/**
 * UX state checks: loading, empty, error, partial, offline, permission.
 *
 * A component that fetches data must tell the user what is happening and what
 * to do next. The detectors look for the data call and then for the missing
 * state; the absence is a hypothesis because the state may be supplied by a
 * parent, a hook or a design-system wrapper.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import { UI_RULE_IDS } from "./catalog"
import { uiFinding } from "./findings"
import { findAll, isMarkupPath, masked, type UiFile } from "./text"

const NETWORK = /\bfetch\s*\(|\baxios\b|\buseQuery\b|\buseSWR\b|\buseMutation\b|\buseInfiniteQuery\b|\buseLazyQuery\b|\bapi\.(?:get|post|put|patch|delete)\b|\btrpc\.|\bgraphql\b/i
const LOADING = /\bloading\b|\bisLoading\b|\bisPending\b|\bpending\b|\bspinner\b|\bSpinner\b|\bskeleton\b|\bSkeleton\b/i
const ERROR = /\berror\b|\bisError\b|\berrorMessage\b|\bfailed\b|\bfailure\b/i
const EMPTY = /\bempty\b|\bEmptyState\b|\bnoData\b|\bno data\b|\bno results\b|\bisEmpty\b|\blength\s*===?\s*0\b|\blength\s*>\s*0\b/i
const RETRY = /\bretry\b|\brefetch\b|\breload\b|\btry again\b|\bonRetry\b|\bonRefresh\b/i
const OFFLINE = /\bnavigator\.onLine\b|\bonLine\b|\bonline\b|\boffline\b|\bOffline\b/i
const PERMISSION = /\bpermission\b|\bcanEdit\b|\bcanDelete\b|\bhasRole\b|\bauthori[sz]e\b|\bforbidden\b|\b403\b/i
const DENIED = /\bdenied\b|\bforbidden\b|\b403\b|\baccess denied\b|\bunauthori[sz]ed\b|\bnot allowed\b/i
const PARTIAL = /\bhasNextPage\b|\bloadMore\b|\bnextCursor\b|\bcursor\b|\buseInfiniteQuery\b|\bpageParam\b/i
const PARTIAL_INDICATOR = /\bisFetching\b|\bloadingMore\b|\bisLoadingMore\b|\bpartial\b|\bPartial\b|\bLoadMore\b/
const LISTING = /\.map\s*\(|<For\b|\bv-for\b|\b{#each\b/

function markup(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isMarkupPath(file.path)))
}

function firstMatch(source: string, pattern: RegExp): { line: number; text: string } | undefined {
  const match = findAll(source, pattern)[0]
  return match ? { line: match.line, text: match.text } : undefined
}

export function scanAsyncState(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const network = firstMatch(file.source, NETWORK)
    if (!network) continue
    if (LOADING.test(file.source) && ERROR.test(file.source) && EMPTY.test(file.source)) continue
    const missing = [
      !LOADING.test(file.source) ? "loading" : "",
      !ERROR.test(file.source) ? "error" : "",
      !EMPTY.test(file.source) ? "empty" : "",
    ].filter(Boolean)
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.asyncStateMissing,
        file,
        line: network.line,
        message: `async data is rendered without a ${missing.join("/")} state`,
        evidence: network.text,
      }),
    )
  }
  return findings
}

export function scanLoadingBlank(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const patterns = [
    /if\s*\(\s*(?:is)?Loading[^)]*\)\s*(?:\{\s*)?return\s+null/gi,
    /(?:is)?Loading\s*\?\s*null\s*:/g,
    /if\s*\(\s*isPending[^)]*\)\s*(?:\{\s*)?return\s+null/gi,
  ]
  for (const file of markup(files)) {
    for (const pattern of patterns) {
      for (const match of findAll(file.source, pattern)) {
        findings.push(
          uiFinding({
            ruleId: UI_RULE_IDS.loadingBlankScreen,
            file,
            line: match.line,
            message: "loading state returns null, so the user sees a blank screen with no status",
            evidence: match.text,
          }),
        )
      }
    }
  }
  return findings
}

export function scanErrorRetry(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const error = firstMatch(file.source, new RegExp(ERROR.source, "i"))
    if (!error) continue
    // A form validation error is not an async error state: the recovery action
    // is the form itself, not a refetch. Require a data call.
    if (!NETWORK.test(file.source)) continue
    if (RETRY.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.errorStateNoRetry,
        file,
        line: error.line,
        message: "error state has no retry, refetch or reload action",
        evidence: error.text,
      }),
    )
  }
  return findings
}

export function scanEmptyState(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (!NETWORK.test(file.source) || !LISTING.test(file.source)) continue
    if (EMPTY.test(file.source)) continue
    const listing = firstMatch(file.source, LISTING)
    if (!listing) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.emptyStateMissing,
        file,
        line: listing.line,
        message: "a fetched list is rendered without an empty-state branch",
        evidence: listing.text,
      }),
    )
  }
  return findings
}

export function scanOffline(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const network = firstMatch(file.source, NETWORK)
    if (!network || OFFLINE.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.offlineNotHandled,
        file,
        line: network.line,
        message: "network call has no offline branch or navigator.onLine check",
        evidence: network.text,
      }),
    )
  }
  return findings
}

export function scanPermissionDenied(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const permission = firstMatch(file.source, PERMISSION)
    if (!permission || DENIED.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.permissionDeniedNotHandled,
        file,
        line: permission.line,
        message: "authorization check has no denied/forbidden state for the user",
        evidence: permission.text,
      }),
    )
  }
  return findings
}

export function scanPartialState(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const partial = firstMatch(file.source, PARTIAL)
    if (!partial || PARTIAL_INDICATOR.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.partialStateMissing,
        file,
        line: partial.line,
        message: "paginated data has no loading-more or partial indicator",
        evidence: partial.text,
      }),
    )
  }
  return findings
}
