/**
 * Keyboard and focus-management checks.
 *
 * A click handler on a non-native element is a barrier unless the element is
 * exposed as a control (role + tabindex) AND responds to a key. A dialog that
 * does not trap focus, ignores Escape or drops focus on close strands a
 * keyboard user; each check is `hypothesis` because a wrapper component or a
 * focus-trap library may implement the missing behaviour outside the file.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import { UI_RULE_IDS } from "./catalog"
import { uiFinding } from "./findings"
import { findAll, findTags, isMarkupPath, masked, parseAttributes, type UiFile } from "./text"

const CLICK_ATTRS = ["onclick", "@click", "v-on:click", "on:click"] as const
const KEY_ATTRS = ["onkeydown", "onkeyup", "onkeypress", "@keydown", "@keyup", "v-on:keydown", "on:keydown"] as const

function markup(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isMarkupPath(file.path)))
}

function attr(attrs: Map<string, string>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = attrs.get(name)
    if (value !== undefined) return value
  }
  return undefined
}

function tabindex(attrs: Map<string, string>): string | undefined {
  return attrs.get("tabindex")
}

export function scanInteractiveRole(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const containers = new Set(["div", "span", "li", "td"])
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, containers)) {
      const { attrs, spread } = parseAttributes(tag.text)
      if (spread) continue
      if (attr(attrs, CLICK_ATTRS) === undefined) continue
      if (attrs.has("role") || tabindex(attrs) !== undefined) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.interactiveNoRole,
          file,
          line: tag.line,
          message: `<${tag.lower}> handles a click but has no role or tabindex, so it is not exposed as a control`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanClickKeyboard(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const containers = new Set(["div", "span", "li", "td"])
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, containers)) {
      const { attrs } = parseAttributes(tag.text)
      if (attr(attrs, CLICK_ATTRS) === undefined) continue
      const role = attrs.get("role")
      if (!role || role.trim() === "" || role.trim().startsWith("{")) continue
      if (role.trim() === "presentation" || role.trim() === "none") continue
      if (attr(attrs, KEY_ATTRS) !== undefined) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.clickNoKeyboard,
          file,
          line: tag.line,
          message: `<${tag.lower}> has role="${role.trim()}" and a click handler but no key handler`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

function dialogTags(file: UiFile) {
  return findTags(file.source).filter((tag) => {
    const attrs = parseAttributes(tag.text).attrs
    return attrs.get("role")?.trim().toLowerCase() === "dialog" || attrs.get("aria-modal")?.trim().toLowerCase() === "true"
  })
}

const FOCUS_TRAP = /\bfocus-?trap\b|\bFocusTrap\b|\buseFocusTrap\b|\binert\b|<dialog\b/i
const ESCAPE = /\bEscape\b|\bonkeydown\b|@keydown|on:keydown|v-on:keydown/i
const FOCUS_RETURN = /\bpreviousFocus\b|\breturnFocus\b|\brestoreFocus\b|\.focus\(\)|\bautoFocus\b|\btriggerRef\b/i

export function scanDialogFocusTrap(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (FOCUS_TRAP.test(file.source)) continue
    for (const tag of dialogTags(file)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.dialogNoFocusTrap,
          file,
          line: tag.line,
          message: "modal dialog has no focus trap; Tab can leave the dialog",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanDialogEscape(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (ESCAPE.test(file.source)) continue
    for (const tag of dialogTags(file)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.dialogNoEscape,
          file,
          line: tag.line,
          message: "modal dialog has no Escape handler",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanDialogFocusReturn(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (FOCUS_RETURN.test(file.source) || FOCUS_TRAP.test(file.source)) continue
    for (const tag of dialogTags(file)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.dialogNoFocusReturn,
          file,
          line: tag.line,
          message: "dialog close path does not restore focus to the trigger",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanTabindex(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const match of findAll(file.source, /\btabindex\s*=\s*(?:"([1-9]\d*)"|'([1-9]\d*)'|\{\s*([1-9]\d*)\s*\})/gi)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.positiveTabindex,
          file,
          line: match.line,
          message: "positive tabindex overrides the natural focus order",
          evidence: match.text,
        }),
      )
    }
  }
  return findings
}
