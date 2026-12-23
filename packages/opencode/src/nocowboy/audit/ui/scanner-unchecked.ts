/**
 * Unchecked-zone collection for the UI/UX runner.
 *
 * Pure: checks, files and statuses are inputs.
 */

import { UI_RULES } from "./catalog"
import type { UiCheckCoverage, UiControlStatus, UiUncheckedZone } from "./scanner-types"
import type { UiScreenshotStatus } from "./screenshots"
import { isMarkupPath, isStylePath, lineOf, unterminatedComment, type UiFile } from "./text"

export function collectRuleUnchecked(checks: readonly UiCheckCoverage[]): UiUncheckedZone[] {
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
  return unchecked
}

export function collectSourceUnchecked(files: readonly UiFile[]): UiUncheckedZone[] {
  const unchecked: UiUncheckedZone[] = []
  for (const file of files) {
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
  return unchecked
}

export function collectMediaUnchecked(
  screenshots: readonly UiScreenshotStatus[],
  controls: readonly UiControlStatus[],
): UiUncheckedZone[] {
  const unchecked: UiUncheckedZone[] = []
  for (const shot of screenshots) {
    if (shot.status === "unchecked") unchecked.push({ id: `screenshot:${shot.state}`, reason: shot.reason ?? "no artifact" })
  }
  for (const control of controls) {
    if (control.status === "unchecked") {
      unchecked.push({ id: `manual:${control.id}`, reason: control.reason ?? "requires attestation" })
    }
  }
  return unchecked
}
