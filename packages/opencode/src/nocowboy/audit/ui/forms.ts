/**
 * Form checks: accessible names, autocomplete, error association, submission.
 *
 * A form is a trust boundary between the user and the product: every field
 * needs a name, every error needs to reach the field, and every submit needs a
 * pending guard and visible feedback. The detectors prove the presence or
 * absence of a marker; a component library may add it at runtime, which is why
 * the non-lexical checks are `hypothesis`.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import { UI_RULE_IDS } from "./catalog"
import { uiFinding } from "./findings"
import { findAll, findTags, isMarkupPath, masked, parseAttributes, type UiFile } from "./text"

const USER_INFO_NAME = /(?:^|[-_])(?:user|username|login|email|e-mail|phone|tel|mobile|first|last|given|family|name|street|address|city|region|state|postal|zip|country|cc-|card|password|new-password|current-password)(?:$|[-_])/i
const PASSWORD_TYPES = new Set(["password"])
const AUTOCOMPLETE_TYPES = new Set(["email", "tel", "password", "text", "url", "search"])
const ERROR_MARKER = /\berror\b|\binvalid\b|\bошибк/i
const ERROR_ARIA = /\baria-invalid\b|\baria-describedby\b|\baria-errormessage\b|\brole\s*=\s*["']alert["']|\baria-live\b/i

function markup(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isMarkupPath(file.path)))
}

function firstLine(source: string, pattern: RegExp): { line: number; text: string } | undefined {
  const match = findAll(source, pattern)[0]
  return match ? { line: match.line, text: match.text } : undefined
}

export function scanAutocomplete(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["input", "select", "textarea"]))) {
      const { attrs, spread } = parseAttributes(tag.text)
      if (spread) continue
      if (attrs.has("autocomplete")) continue
      const type = attrs.get("type")?.trim().toLowerCase() ?? ""
      const name = attrs.get("name") ?? attrs.get("id") ?? ""
      if (type.startsWith("{")) continue
      const looksLikeUserInfo =
        AUTOCOMPLETE_TYPES.has(type) && (PASSWORD_TYPES.has(type) || USER_INFO_NAME.test(`-${name}-`))
      if (!looksLikeUserInfo) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.autocompleteMissing,
          file,
          line: tag.line,
          message: `<${tag.lower}${type ? ` type="${type}"` : ""}${name ? ` name="${name}"` : ""}> has no autocomplete token`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanLabelFor(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const ids = new Set<string>()
    for (const match of findAll(file.source, /\bid\s*=\s*["']([^"']+)["']/g)) {
      const value = /["']([^"']+)["']/.exec(match.text)?.[1]
      if (value) ids.add(value)
    }
    for (const tag of findTags(file.source, new Set(["label"]))) {
      const attrs = parseAttributes(tag.text).attrs
      const target = attrs.get("for") ?? attrs.get("htmlfor")
      if (target === undefined || target.trim() === "" || target.trim().startsWith("{")) continue
      if (ids.has(target.trim())) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.labelForMismatch,
          file,
          line: tag.line,
          message: `label targets "${target.trim()}" but no element with that id exists in this file`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanErrorIdentification(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const hasControl = /<(?:input|select|textarea|form)\b/i.test(file.source)
    if (!hasControl) continue
    const error = firstLine(file.source, ERROR_MARKER)
    if (!error) continue
    if (ERROR_ARIA.test(file.source)) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.errorIdentificationMissing,
        file,
        line: error.line,
        message: "validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)",
        evidence: error.text,
      }),
    )
  }
  return findings
}

const SUBMIT = /\bonSubmit\b|@submit|on:submit|v-on:submit/i
const PENDING = /\bdisabled\b|\bisPending\b|\bisSubmitting\b|\bsubmitting\b|\bpending\b|\bisLoading\b/i
const FEEDBACK = /\bsuccess\b|\bsaved\b|\berror\b|\btoast\b|\bmessage\b|\bconfirmation\b|\bsnackbar\b/i

export function scanFormDoubleSubmit(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["form"]))) {
      const { attrs } = parseAttributes(tag.text)
      const submit = attrs.get("onsubmit") ?? attrs.get("@submit") ?? attrs.get("on:submit") ?? attrs.get("v-on:submit")
      if (submit === undefined) continue
      if (PENDING.test(file.source)) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.formDoubleSubmit,
          file,
          line: tag.line,
          message: "form submit handler has no pending/disabled guard; a double click submits twice",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanFormFeedback(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (!SUBMIT.test(file.source)) continue
    if (FEEDBACK.test(file.source)) continue
    const submit = firstLine(file.source, SUBMIT)
    if (!submit) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.formNoFeedback,
        file,
        line: submit.line,
        message: "form submission has no success or error feedback in the component",
        evidence: submit.text,
      }),
    )
  }
  return findings
}
