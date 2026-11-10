/**
 * i18n and RTL checks.
 *
 * A translatable interface keeps every user-facing string outside the
 * component, formats dates and numbers through the locale system, and mirrors
 * for right-to-left. The detectors are deliberately lexical and stay `info` or
 * `hypothesis`: a wrapper component may translate the child, and a physical CSS
 * property is not wrong until the project gains an RTL locale.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import { UI_RULE_IDS } from "./catalog"
import { uiFinding } from "./findings"
import {
  contentOffset,
  findAll,
  findTags,
  isMarkupPath,
  isStylePath,
  lineOf,
  masked,
  parseAttributes,
  parseDeclarations,
  type UiFile,
} from "./text"

const PLURAL = /\bplural\b|\bPluralRules\b|\bpluralize\b|\b_other\b|\b_one\b|\b_plural\b/i
const LETTER = /[\p{L}]/u
const WORD = /[\p{L}][\p{L}'’-]{1,}/gu

function markup(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isMarkupPath(file.path)))
}

function styles(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isStylePath(file.path)))
}

const CODE_LIKE = /[(){};=]|\b(?:return|const|let|var|function|if|else|import|export|useRef|useEffect|=>|class|interface|type)\b/

function isUserFacingText(value: string): boolean {
  const text = value.trim()
  if (text.length < 6) return false
  // The tag scanner sees whatever sits between two tags; JSX expressions and
  // JavaScript statements are not user-facing copy.
  if (CODE_LIKE.test(text)) return false
  if (!LETTER.test(text)) return false
  if (/^(?:https?:\/\/|\/\/|\/|\.{1,2}\/)/i.test(text)) return false
  if (/^[-+]?\d[\d\s.,%:/-]*$/.test(text)) return false
  const words = text.match(WORD) ?? []
  if (words.length < 2) return text.length >= 12
  return true
}

/** JSX text nodes (`>text<`) and microcopy attributes not routed through `t()`. */
export function scanHardcodedStrings(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const match of findAll(file.source, />([^<>{}]+)</g)) {
      const text = match.text.slice(1, -1)
      if (!isUserFacingText(text)) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.hardcodedString,
          file,
          line: match.line,
          message: `user-facing string is hardcoded: "${text.trim().slice(0, 80)}"`,
          evidence: match.text,
        }),
      )
    }
    for (const tag of findTags(file.source)) {
      const attrs = parseAttributes(tag.text).attrs
      for (const name of ["placeholder", "title", "aria-label"] as const) {
        const value = attrs.get(name)
        if (value === undefined || value.trim().startsWith("{") || !isUserFacingText(value)) continue
        if (/\bt\s*\(/.test(value)) continue
        findings.push(
          uiFinding({
            ruleId: UI_RULE_IDS.hardcodedString,
            file,
            line: tag.line,
            message: `user-facing ${name} is hardcoded: "${value.trim().slice(0, 80)}"`,
            evidence: tag.text,
          }),
        )
      }
    }
  }
  return findings
}

export function scanPlurals(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const patterns = [
    /\{\s*(?:count|total|n|length|num|page|size)\w*\s*\}\s+[A-Za-z]+s\b/gi,
    /\$\{\s*\w*(?:count|total|length|num|page)\w*\s*\}\s+[A-Za-z]+s\b/gi,
  ]
  for (const file of markup(files)) {
    if (PLURAL.test(file.source)) continue
    for (const pattern of patterns) {
      for (const match of findAll(file.source, pattern)) {
        findings.push(
          uiFinding({
            ruleId: UI_RULE_IDS.pluralMissing,
            file,
            line: match.line,
            message: "counted noun uses a fixed plural; add a pluralization helper for 1/2/5 forms",
            evidence: match.text,
          }),
        )
      }
    }
  }
  return findings
}

export function scanDateLocale(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const pattern = /(?:toLocaleDateString|toLocaleString|toLocaleTimeString|Intl\.(?:DateTimeFormat|NumberFormat|RelativeTimeFormat))\s*\(\s*["']([a-z]{2}(?:-[A-Za-z]{2,4})?)["']/g
  for (const file of markup(files)) {
    for (const match of findAll(file.source, pattern)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.hardcodedDateLocale,
          file,
          line: match.line,
          message: `date/number formatting hardcodes the "${match.text.split(/["']/)[1]}" locale`,
          evidence: match.text,
        }),
      )
    }
  }
  return findings
}

export function scanNumberFormat(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (!/[$€₽£¥]/.test(file.source)) continue
    for (const match of findAll(file.source, /\.toFixed\s*\(\s*\d+\s*\)/g)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.hardcodedNumberFormat,
          file,
          line: match.line,
          message: "number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat",
          evidence: match.text,
        }),
      )
    }
  }
  return findings
}

const LOGICAL = /margin-inline|padding-inline|border-inline|inset-inline|text-align\s*:\s*(?:start|end)|:dir\(|\[dir\s*=|--safe-area/i
const RTL_SIGNAL = /\brtl\b|\bRTL\b|\bdirection\s*:\s*rtl\b/

export function scanRtlPhysicalProperties(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const pattern = /(?:margin|padding|border)-(?:left|right)\s*:|(?<![\w-])(?:left|right)\s*:|text-align\s*:\s*(?:left|right)\b/g
  for (const file of styles(files)) {
    if (LOGICAL.test(file.source) || RTL_SIGNAL.test(file.source)) continue
    const matches = findAll(file.source, pattern)
    const first = matches[0]
    if (!first) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.rtlPhysicalProperty,
        file,
        line: first.line,
        message: `${matches.length} physical direction declaration(s) will not mirror in RTL; use margin-inline/padding-inline/inset-inline/start-end`,
        evidence: first.text,
      }),
    )
  }
  return findings
}

export function scanRtlDirection(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["html"]))) {
      const attrs = parseAttributes(tag.text).attrs
      if (attrs.has("dir")) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.rtlDirectionMissing,
          file,
          line: tag.line,
          message: "<html> has no dir attribute, so the document cannot switch to RTL",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

const NOWRAP_SELECTOR = /(?:button|btn|nav|menu|tab|link|breadcrumb|label)\b/i

export function scanTextOverflow(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of styles(files)) {
    const expression = /([^{}]+)\{([^{}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = expression.exec(file.source)) !== null) {
      const selector = (match[1] ?? "").trim()
      if (!NOWRAP_SELECTOR.test(selector)) continue
      const line = lineOf(file.source, contentOffset(match[1] ?? "", match.index))
      const declarations = parseDeclarations(match[2] ?? "", line)
      const nowrap = declarations.find((entry) => entry.property === "white-space" && /nowrap/i.test(entry.value))
      if (!nowrap) continue
      const mitigated = declarations.some(
        (entry) =>
          entry.property === "text-overflow" ||
          (entry.property === "overflow" && /hidden|ellipsis/.test(entry.value)) ||
          entry.property === "min-width",
      )
      if (mitigated) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.textOverflowRisk,
          file,
          line: nowrap.line,
          message: `nowrap text in "${selector}" has no ellipsis, hidden overflow or min-width; a long translation will overflow`,
          evidence: nowrap.value,
        }),
      )
    }
  }
  return findings
}
