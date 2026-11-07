/**
 * CSS detectors: literal colour/spacing, cascade overrides, z-index layers.
 * Project-wide selector and token rules live in `css-project.ts`.
 */

import type { AuditFinding } from "../../../finding"
import { emit, matches, selectorBefore, type ScanContext } from "./shared"

const HEX_OR_FUNCTION_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)\n]*\)/g
const SPACING_PROPERTY = /(?:margin|padding|gap|inset|top|right|bottom|left)(?:-[a-z]+)?\s*:\s*([^;{}]+)/gi
const SPACING_VALUE = /\b(\d+(?:\.\d+)?)(px|rem|em)\b/gi
const IMPORTANT = /!\s*important/gi
const Z_INDEX = /z-index\s*:\s*(-?\d+)/gi

function colorFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, HEX_OR_FUNCTION_COLOR)) {
    const lineStart = context.source.lastIndexOf("\n", match.index) + 1
    const lineEnd = context.source.indexOf("\n", match.index)
    const line = context.source.slice(lineStart, lineEnd === -1 ? context.source.length : lineEnd)
    // A token definition is the design system's source, not hardcoded drift.
    if (/^\s*--[A-Za-z0-9_-]+\s*:/.test(line)) continue
    findings.push(
      emit(
        context,
        "asset/css-hardcoded-color",
        match.index,
        `hardcoded colour ${match[0]} instead of a design token`,
        [line.trim()],
        `${selectorBefore(context.source, match.index)}:${match[0].toLowerCase()}`,
      ),
    )
  }
  return findings
}

function spacingFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const property of matches(context.source, SPACING_PROPERTY)) {
    const value = property[1] ?? ""
    if (/\bvar\(|calc\(/.test(value)) continue
    for (const size of matches(value, SPACING_VALUE)) {
      const amount = Number(size[1])
      if (!Number.isFinite(amount) || amount <= 1) continue
      findings.push(
        emit(
          context,
          "asset/css-magic-spacing",
          property.index,
          `hardcoded spacing ${size[0]} instead of a spacing token`,
          [property[0].trim()],
          `${selectorBefore(context.source, property.index)}:${size[0]}`,
        ),
      )
    }
  }
  return findings
}

function importantFindings(context: ScanContext): AuditFinding[] {
  return matches(context.source, IMPORTANT).map((match) =>
    emit(
      context,
      "asset/css-important",
      match.index,
      "!important overrides the cascade",
      [selectorBefore(context.source, match.index)],
      selectorBefore(context.source, match.index),
    ),
  )
}

function zIndexFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, Z_INDEX)) {
    const value = Number(match[1])
    if (!Number.isFinite(value) || value === 0) continue
    findings.push(
      emit(
        context,
        "asset/css-z-index",
        match.index,
        `hardcoded z-index ${match[1]} instead of a layer token`,
        [selectorBefore(context.source, match.index)],
        `${selectorBefore(context.source, match.index)}:${match[1]}`,
      ),
    )
  }
  return findings
}

export function scanCssFile(context: ScanContext): AuditFinding[] {
  return [
    ...colorFindings(context),
    ...spacingFindings(context),
    ...importantFindings(context),
    ...zIndexFindings(context),
  ]
}
