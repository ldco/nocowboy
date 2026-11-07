/** HTML accessibility basics and inline event handlers. */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const IMG_TAG = /<img\b[^>]*>/gi
const CONTROL_TAG = /<(input|select|textarea)\b[^>]*>/gi
const LABEL_TAG = /<label\b[^>]*\bfor\s*=\s*["']([^"']+)["'][^>]*>/gi
const EMPTY_INTERACTIVE = /<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi
const INLINE_HANDLER = /\s(on[a-z]{3,})\s*=\s*["'][^"']*["']/gi
const HTML_OPEN = /<html\b[^>]*>/gi

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*["']?([^"'\\s>]+)`, "i").exec(tag)
  return match?.[1]
}

function langFindings(context: ScanContext): AuditFinding[] {
  const html = matches(context.source, HTML_OPEN)[0]
  if (!html || attribute(html[0], "lang") !== undefined) return []
  return [emit(context, "asset/html-lang", html.index, "<html> has no lang attribute", ["<html>"], "html")]
}

function imageFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, IMG_TAG)) {
    if (attribute(match[0], "alt") !== undefined) continue
    findings.push(emit(context, "asset/html-image-alt", match.index, "<img> has no alt attribute", [match[0]], match[0]))
  }
  return findings
}

function formFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  const labelTargets = new Set<string>()
  for (const match of matches(context.source, LABEL_TAG)) labelTargets.add(match[1])
  for (const match of matches(context.source, CONTROL_TAG)) {
    const tag = match[0]
    if (/\btype\s*=\s*["']?hidden/i.test(tag)) continue
    if (attribute(tag, "aria-label") || attribute(tag, "aria-labelledby") || attribute(tag, "title")) continue
    const id = attribute(tag, "id")
    if (id && labelTargets.has(id)) continue
    findings.push(emit(context, "asset/html-form-label", match.index, "form control has no associated label", [tag], id ?? tag))
  }
  return findings
}

function emptyInteractiveFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, EMPTY_INTERACTIVE)) {
    const tag = match[0]
    const text = match[3].replace(/<[^>]*>/g, "").trim()
    if (text !== "") continue
    const opening = `<${match[1]} ${match[2]}`
    if (attribute(opening, "aria-label") || attribute(opening, "aria-labelledby")) continue
    findings.push(
      emit(context, "asset/html-form-label", match.index, `empty <${match[1].toLowerCase()}> has no accessible name`, [tag], tag),
    )
  }
  return findings
}

function inlineHandlerFindings(context: ScanContext): AuditFinding[] {
  return matches(context.source, INLINE_HANDLER).map((match) =>
    emit(context, "asset/html-inline-handler", match.index, `inline handler ${match[1]} bypasses the event layer`, [match[0].trim()], match[1]),
  )
}

export function scanHtml(context: ScanContext): AuditFinding[] {
  return [
    ...langFindings(context),
    ...imageFindings(context),
    ...formFindings(context),
    ...emptyInteractiveFindings(context),
    ...inlineHandlerFindings(context),
  ]
}
