/**
 * Dangerous-action checks: confirmation, undo, destructive styling.
 *
 * Deleting data is a one-way operation from the user's point of view. The
 * detector finds a destructive handler (a delete/remove/destroy/purge call
 * bound to a user event) and then checks whether the file carries a
 * confirmation, a recovery path and a destructive affordance. All three are
 * `hypothesis`: a shared `confirm()` wrapper or a design-system button variant
 * may live outside the component.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import { UI_RULE_IDS } from "./catalog"
import { uiFinding } from "./findings"
import { findAll, findTags, isMarkupPath, masked, parseAttributes, type UiFile } from "./text"

const DESTRUCTIVE_EVENT =
  /(?:onClick|onSubmit|@click|on:click|v-on:click)\s*=\s*\{?[^}\n]*\b(?:delete|remove|destroy|purge|wipe|truncate|revoke)\w*/i
const DESTRUCTIVE_HANDLER =
  /\b(?:const|function|let)\s+(?:handle)?(?:Delete|Remove|Destroy|Purge|Wipe|Truncate|Revoke)\w*\s*=|\b(?:handle)?(?:Delete|Remove|Destroy|Purge|Wipe|Truncate|Revoke)\w*\s*\(/i
const CONFIRM = /\bconfirm\b|\bAlertDialog\b|\bConfirmDialog\b|\bDialog\b|\bModal\b|\bwindow\.confirm\b/i
const UNDO = /\bundo\b|\bUndo\b|\btoast\b|\bToast\b|\bsnackbar\b|\bSnackbar\b|\brestore\b|\brecover/i
const DESTRUCTIVE_STYLE = /\b(?:danger|destructive|critical|dangerous|delete|warning)\b|\bred\b|#(?:dc2626|ef4444|b91c1c)/i

function markup(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isMarkupPath(file.path)))
}

function destructiveLine(source: string): { line: number; text: string } | undefined {
  const match = findAll(source, DESTRUCTIVE_EVENT)[0] ?? findAll(source, DESTRUCTIVE_HANDLER)[0]
  return match ? { line: match.line, text: match.text } : undefined
}

export function scanDestructiveConfirm(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const destructive = destructiveLine(file.source)
    if (!destructive) continue
    if (CONFIRM.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.destructiveNoConfirm,
        file,
        line: destructive.line,
        message: "destructive action has no confirmation dialog or confirm() guard",
        evidence: destructive.text,
      }),
    )
  }
  return findings
}

export function scanDestructiveUndo(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const destructive = destructiveLine(file.source)
    if (!destructive) continue
    if (UNDO.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.destructiveNoUndo,
        file,
        line: destructive.line,
        message: "destructive action has no undo or recovery toast",
        evidence: destructive.text,
      }),
    )
  }
  return findings
}

export function scanDestructiveStyling(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["button", "a"]))) {
      const { attrs, spread } = parseAttributes(tag.text)
      if (spread) continue
      const probe = [...attrs.entries()].map(([name, value]) => `${name}=${value}`).join(" ")
      if (!/delete|remove|destroy|purge|wipe|truncate|revoke/i.test(probe)) continue
      if (DESTRUCTIVE_STYLE.test(probe) || DESTRUCTIVE_STYLE.test(tag.text)) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.destructiveStylingMissing,
          file,
          line: tag.line,
          message: "destructive control has no danger/destructive variant or class",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}
