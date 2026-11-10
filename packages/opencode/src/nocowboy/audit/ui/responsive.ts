/**
 * Responsive, touch and zoom checks.
 *
 * WCAG 2.2 requires that content reflows at 320 CSS px and 400% zoom, that
 * zoom is not disabled, and that pointer targets are at least 24x24 CSS px.
 * The style checks read declared sizes; a declared width can still grow through
 * padding, so the rule is a hypothesis. A viewport with `user-scalable=no` is
 * proof and is confirmed.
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
  isDocumentPath,
  isManifestPath,
  isStylePath,
  lineOf,
  masked,
  parseAttributes,
  parseDeclarations,
  type UiFile,
} from "./text"

function documents(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isDocumentPath(file.path)))
}

function styles(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isStylePath(file.path)))
}

function manifests(files: readonly UiFile[]): UiFile[] {
  return files.filter((file) => isManifestPath(file.path))
}

interface ViewportMeta {
  content: string | undefined
  /** Line of the `content` declaration: that is where the offender sits. */
  contentLine: number
}

function viewportMeta(file: UiFile): ViewportMeta | undefined {
  for (const tag of findTags(file.source, new Set(["meta"]))) {
    const attrs = parseAttributes(tag.text).attrs
    if (attrs.get("name")?.trim().toLowerCase() !== "viewport") continue
    const declaration = /\bcontent\s*=/i.exec(tag.text)
    return {
      content: attrs.get("content"),
      contentLine: declaration ? lineOf(file.source, tag.index + declaration.index) : tag.line,
    }
  }
  return undefined
}

export function scanViewportZoom(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of documents(files)) {
    const meta = viewportMeta(file)
    if (!meta || meta.content === undefined || meta.content.trim().startsWith("{")) continue
    const content = meta.content
    const noScale = /user-scalable\s*=\s*(?:no|0)\b/i.test(content)
    const maxScale = /maximum-scale\s*=\s*([0-9.]+)/i.exec(content)
    const capped = maxScale !== null && Number(maxScale[1]) < 5
    if (!noScale && !capped) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.viewportZoomDisabled,
        file,
        line: meta.contentLine,
        message: `viewport disables zoom (${noScale ? "user-scalable=no" : `maximum-scale=${maxScale?.[1]}`})`,
        evidence: content,
      }),
    )
  }
  return findings
}

export function scanViewportMissing(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of documents(files)) {
    if (viewportMeta(file)?.content !== undefined) continue
    const html = findTags(file.source, new Set(["html"]))[0] ?? findTags(file.source, new Set(["head"]))[0]
    if (!html) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.viewportMissing,
        file,
        line: html.line,
        message: "HTML document has no <meta name=\"viewport\">, so mobile browsers use a desktop layout",
        evidence: html.text,
      }),
    )
  }
  return findings
}

const TARGET_SELECTOR = /(?:^|[\s,>+~.#])(?:button|a|input|select|textarea|\[role=["']?button|btn|button|icon-button|tap-target|clickable)\b/i

export function scanTouchTargets(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of styles(files)) {
    const expression = /([^{}]+)\{([^{}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = expression.exec(file.source)) !== null) {
      const selector = (match[1] ?? "").trim()
      if (!TARGET_SELECTOR.test(selector) || /\bsvg\b/i.test(selector)) continue
      const line = lineOf(file.source, contentOffset(match[1] ?? "", match.index))
      const declarations = parseDeclarations(match[2] ?? "", line)
      for (const entry of declarations) {
        if (!/^(?:width|height|min-width|min-height)$/.test(entry.property)) continue
        const size = /^(-?\d+(?:\.\d+)?)px$/i.exec(entry.value.trim())
        if (!size || Number(size[1]) >= 24) continue
        findings.push(
          uiFinding({
            ruleId: UI_RULE_IDS.touchTargetSmall,
            file,
            line: entry.line,
            message: `touch target declares ${entry.property}: ${entry.value}, below 24x24 CSS px ("${selector}")`,
            evidence: entry.value,
          }),
        )
      }
    }
  }
  return findings
}

export function scanSafeArea(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of styles(files)) {
    if (/env\(\s*safe-area-inset/i.test(file.source)) continue
    const expression = /([^{}]+)\{([^{}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = expression.exec(file.source)) !== null) {
      const selector = (match[1] ?? "").trim()
      const line = lineOf(file.source, contentOffset(match[1] ?? "", match.index))
      const declarations = parseDeclarations(match[2] ?? "", line)
      const fixed = declarations.some((entry) => entry.property === "position" && /fixed|sticky/.test(entry.value))
      const bottom = declarations.some(
        (entry) => (entry.property === "bottom" || entry.property === "inset-block-end") && entry.value.trim() === "0",
      )
      if (!fixed || !bottom) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.safeAreaMissing,
          file,
          line,
          message: `fixed bottom UI ("${selector}") ignores env(safe-area-inset-bottom)`,
          evidence: selector,
        }),
      )
    }
  }
  return findings
}

const LAYOUT_SELECTOR = /(?:^|[\s,>+~])(?:body|html|#root|#app|\.container|\.page|\.layout|\.shell|\.wrapper|main)\b/i

export function scanFixedWidth(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of styles(files)) {
    const expression = /([^{}]+)\{([^{}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = expression.exec(file.source)) !== null) {
      const selector = (match[1] ?? "").trim()
      if (!LAYOUT_SELECTOR.test(selector)) continue
      const line = lineOf(file.source, contentOffset(match[1] ?? "", match.index))
      const declarations = parseDeclarations(match[2] ?? "", line)
      const width = declarations.find((entry) => entry.property === "width")
      if (!width) continue
      const size = /^(\d+(?:\.\d+)?)px$/i.exec(width.value.trim())
      if (!size || Number(size[1]) <= 480) continue
      if (declarations.some((entry) => entry.property === "max-width")) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.fixedWidthOverflow,
          file,
          line: width.line,
          message: `layout container has width: ${width.value} with no max-width, so it overflows a 320px viewport ("${selector}")`,
          evidence: width.value,
        }),
      )
    }
  }
  return findings
}

export function scanOrientation(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of manifests(files)) {
    for (const match of findAll(file.source, /"orientation"\s*:\s*"(portrait|landscape)(?:-[a-z]+)?"/gi)) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.orientationLocked,
          file,
          line: match.line,
          message: `web manifest locks the orientation to ${match.text.split(':')[1]?.trim().replace(/"/g, "")}`,
          evidence: match.text,
        }),
      )
    }
  }
  return findings
}
