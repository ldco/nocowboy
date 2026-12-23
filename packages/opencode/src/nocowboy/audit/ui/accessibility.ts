/**
 * Deterministic WCAG 2.2 checks over markup and stylesheets.
 *
 * Each detector proves a lexical fact: an `<img>` with no text alternative, a
 * control with no accessible name, a positive tabindex, a contrast ratio below
 * the AA threshold. The finding factory marks the rules whose evidence can come
 * from a parent or a runtime value as `hypothesis`; a spread (`{...props}`)
 * suppresses the claim entirely because the attribute may be supplied there.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import { UI_RULE_IDS } from "./catalog"
import { contrastRatio, formatRatio, isLargeText, parseColor } from "./contrast"
import { uiFinding } from "./findings"
import { parseDeclarations, type Declaration } from "./text"
import {
  contentOffset,
  contentOf,
  findAll,
  findTags,
  isMarkupPath,
  isStylePath,
  lineOf,
  masked,
  parseAttributes,
  visibleText,
  type UiFile,
  type UiTag,
} from "./text"

/** WAI-ARIA 1.2 roles. `doc-*` and `graphics-*` families are allowed by prefix. */
const ARIA_ROLES: ReadonlySet<string> = new Set([
  "alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption", "cell",
  "checkbox", "code", "columnheader", "combobox", "complementary", "contentinfo", "definition", "deletion",
  "dialog", "directory", "document", "emphasis", "feed", "figure", "form", "generic", "grid", "gridcell",
  "group", "heading", "img", "insertion", "link", "list", "listbox", "listitem", "log", "main", "marquee",
  "math", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "meter", "navigation", "none",
  "note", "option", "paragraph", "presentation", "progressbar", "radio", "radiogroup", "region", "row",
  "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider", "spinbutton", "status",
  "strong", "subscript", "superscript", "switch", "tab", "table", "tablist", "tabpanel", "term", "textbox",
  "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
])

function markup(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isMarkupPath(file.path)))
}

function style(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isStylePath(file.path)))
}

function hasNonEmpty(attrs: Map<string, string>, name: string): boolean {
  const value = attrs.get(name)
  return value !== undefined && value.trim() !== "" && !value.trim().startsWith("{")
}

function isDynamic(value: string | undefined): boolean {
  return value !== undefined && value.trim().startsWith("{")
}

function literalIds(file: UiFile): Set<string> {
  const ids = new Set<string>()
  for (const match of findAll(file.source, /\bid\s*=\s*["']([^"']+)["']/g)) {
    const value = /["']([^"']+)["']/.exec(match.text)?.[1]
    if (value) ids.add(value)
  }
  return ids
}

function labelTargets(file: UiFile): Set<string> {
  const targets = new Set<string>()
  for (const match of findAll(file.source, /\b(?:htmlFor|for)\s*=\s*["']([^"']+)["']/g)) {
    const value = /["']([^"']+)["']/.exec(match.text)?.[1]
    if (value) targets.add(value)
  }
  return targets
}

function isWrappedInLabel(file: UiFile, tag: UiTag): boolean {
  const before = file.source.slice(Math.max(0, tag.index - 800), tag.index)
  const open = before.lastIndexOf("<label")
  if (open === -1) return false
  const close = before.lastIndexOf("</label")
  return open > close
}

const SKIPPED_INPUT_TYPES: ReadonlySet<string | undefined> = new Set<string | undefined>(["hidden", "submit", "button", "reset", "image"])

export function scanImageAlt(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["img"]))) {
      const { attrs, spread } = parseAttributes(tag.text)
      if (spread) continue
      if (attrs.has("alt") || hasNonEmpty(attrs, "aria-label") || hasNonEmpty(attrs, "aria-labelledby")) continue
      if (attrs.get("aria-hidden") === "true") continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.imgAltMissing,
          file,
          line: tag.line,
          message: "<img> has no alt, aria-label, aria-labelledby or aria-hidden",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanRedundantAlt(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const redundant = /^(?:image|picture|photo|img|icon|logo|graphic|screenshot|avatar)\b/i
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["img"]))) {
      const alt = parseAttributes(tag.text).attrs.get("alt")
      if (!alt || isDynamic(alt)) continue
      const value = alt.trim()
      const fileName = /\.(?:png|jpe?g|gif|svg|webp|avif)$/i.test(value)
      if (!redundant.test(value) && !fileName) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.imgAltRedundant,
          file,
          line: tag.line,
          message: `alt text "${value}" repeats the medium or the file name instead of describing the content`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanFormControlLabels(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const controls = new Set(["input", "select", "textarea"])
  for (const file of markup(files)) {
    const ids = literalIds(file)
    const targets = labelTargets(file)
    for (const tag of findTags(file.source, controls)) {
      const { attrs, spread } = parseAttributes(tag.text)
      if (spread) continue
      const type = attrs.get("type")?.trim().toLowerCase()
      if (tag.lower === "input" && (isDynamic(attrs.get("type")) || SKIPPED_INPUT_TYPES.has(type))) continue
      if (hasNonEmpty(attrs, "aria-label") || hasNonEmpty(attrs, "aria-labelledby") || hasNonEmpty(attrs, "title")) continue
      const id = attrs.get("id")
      if (id && ids.has(id) && targets.has(id)) continue
      if (isWrappedInLabel(file, tag)) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.formControlLabelMissing,
          file,
          line: tag.line,
          message: `<${tag.lower}> has no associated <label>, aria-label, aria-labelledby or title`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanEmptyAriaLabel(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source)) {
      const attrs = parseAttributes(tag.text).attrs
      for (const name of ["aria-label", "aria-labelledby"] as const) {
        const value = attrs.get(name)
        if (value === undefined || isDynamic(value) || value.trim() !== "") continue
        findings.push(
          uiFinding({
            ruleId: UI_RULE_IDS.ariaLabelEmpty,
            file,
            line: tag.line,
            message: `${name} is an empty string, so the element has no accessible name`,
            evidence: tag.text,
          }),
        )
      }
    }
  }
  return findings
}

function validRole(role: string): boolean {
  if (ARIA_ROLES.has(role)) return true
  return role.startsWith("doc-") || role.startsWith("graphics-")
}

export function scanAriaRoles(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source)) {
      const role = parseAttributes(tag.text).attrs.get("role")
      if (role === undefined || isDynamic(role)) continue
      const tokens = role.trim().split(/\s+/).filter(Boolean)
      const invalid = tokens.filter((token) => !validRole(token))
      if (invalid.length === 0) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.ariaRoleInvalid,
          file,
          line: tag.line,
          message: `role contains an invalid ARIA role: ${invalid.join(", ")}`,
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanAriaHiddenFocusable(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source)) {
      const attrs = parseAttributes(tag.text).attrs
      if (attrs.get("aria-hidden")?.trim().toLowerCase() !== "true") continue
      const tabindex = attrs.get("tabindex")?.trim()
      const positiveTab = tabindex !== undefined && /^\d+$/.test(tabindex) && Number(tabindex) >= 0
      const focusable = positiveTab || attrs.has("href") || attrs.get("contenteditable")?.toLowerCase() === "true"
      if (!focusable) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.ariaHiddenFocusable,
          file,
          line: tag.line,
          message: "aria-hidden=\"true\" is set on an element that remains focusable",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

export function scanHeadingOrder(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    const headings = findTags(file.source, new Set(["h1", "h2", "h3", "h4", "h5", "h6"]))
    let previous = 0
    for (const heading of headings) {
      const level = Number(heading.lower[1])
      if (previous > 0 && level > previous + 1) {
        findings.push(
          uiFinding({
            ruleId: UI_RULE_IDS.headingOrder,
            file,
            line: heading.line,
            message: `heading level jumps from h${previous} to h${level}`,
            evidence: heading.text,
          }),
        )
      }
      previous = level
    }
  }
  return findings
}

export function scanTableHeaders(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (!/<td\b/i.test(file.source)) continue
    for (const table of findTags(file.source, new Set(["table"]))) {
      const close = file.source.toLowerCase().indexOf("</table", table.contentStart)
      const body = close === -1 ? file.source.slice(table.contentStart) : file.source.slice(table.contentStart, close)
      if (/<th\b/i.test(body)) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.tableHeaderMissing,
          file,
          line: table.line,
          message: "data table has <td> cells but no <th> header cells",
          evidence: table.text,
        }),
      )
    }
  }
  return findings
}

const SKIP_LINK = /skip\s*(?:to|navigation|content)|href\s*=\s*["']#(?:main|content|main-content)["']/i

export function scanSkipLink(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    if (!/<main\b/i.test(file.source)) continue
    if (!/<(?:nav|header)\b/i.test(file.source)) continue
    if (SKIP_LINK.test(file.source)) continue
    const main = findTags(file.source, new Set(["main"]))[0]
    if (!main) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.skipLinkMissing,
        file,
        line: main.line,
        message: "page has repeated navigation and <main> but no skip link",
        evidence: main.text,
      }),
    )
  }
  return findings
}

export function scanIconButtonLabel(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of markup(files)) {
    for (const tag of findTags(file.source, new Set(["button"]))) {
      const { attrs, spread } = parseAttributes(tag.text)
      if (spread) continue
      if (hasNonEmpty(attrs, "aria-label") || hasNonEmpty(attrs, "aria-labelledby") || hasNonEmpty(attrs, "title")) continue
      const content = contentOf(file.source, tag)
      if (content === undefined) continue
      const iconOnly = /<(?:svg|i|Icon|[A-Z][A-Za-z0-9]*Icon)\b/.test(content)
      if (!iconOnly) continue
      const text = visibleText(content)
      if (text !== "") continue
      if (content.includes("{") && !iconOnly) continue
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.iconButtonNoLabel,
          file,
          line: tag.line,
          message: "icon-only <button> has no aria-label, aria-labelledby or title",
          evidence: tag.text,
        }),
      )
    }
  }
  return findings
}

function numericPx(value: string): number | undefined {
  const match = /^(-?\d+(?:\.\d+)?)px$/i.exec(value.trim())
  return match ? Number(match[1]) : undefined
}

function declared(declarations: readonly Declaration[], property: string): Declaration | undefined {
  return declarations.find((entry) => entry.property === property)
}

function contrastFinding(file: UiFile, declarations: readonly Declaration[], selector: string, line: number): AuditFinding | undefined {
  const foreground = declared(declarations, "color")
  const background = declared(declarations, "background-color") ?? declared(declarations, "background")
  if (!foreground || !background) return undefined
  if (/var\(/i.test(foreground.value) || /var\(/i.test(background.value)) return undefined
  const fg = parseColor(foreground.value)
  const bg = parseColor(background.value)
  if (!fg || !bg) return undefined
  const size = numericPx(declared(declarations, "font-size")?.value ?? "")
  const weight = declared(declarations, "font-weight")?.value ?? ""
  const bold = weight === "bold" || Number(weight) >= 700
  const large = isLargeText(size, bold)
  const threshold = large ? 3 : 4.5
  const ratio = contrastRatio(fg, bg)
  if (ratio >= threshold) return undefined
  return uiFinding({
    ruleId: UI_RULE_IDS.contrastInsufficient,
    file,
    line: foreground.line,
    message: `contrast ${formatRatio(ratio)} is below ${threshold}:1 for ${large ? "large" : "normal"} text ("${selector.trim()}")`,
    evidence: `color: ${foreground.value}; background: ${background.value}`,
  })
}

export function scanContrast(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of style(files)) {
    const expression = /([^{}]+)\{([^{}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = expression.exec(file.source)) !== null) {
      const selector = (match[1] ?? "").trim()
      if (!selector || selector.startsWith("@")) continue
      const line = lineOf(file.source, contentOffset(match[1] ?? "", match.index))
      const declarations = parseDeclarations(match[2] ?? "", line)
      const finding = contrastFinding(file, declarations, selector, line)
      if (finding) findings.push(finding)
    }
  }
  for (const file of markup(files)) {
    for (const tag of findTags(file.source)) {
      const styleValue = parseAttributes(tag.text).attrs.get("style")
      if (!styleValue) continue
      const declarations = parseDeclarations(styleValue.replace(/^\{|\}$/g, ""), tag.line)
      const finding = contrastFinding(file, declarations, tag.text, tag.line)
      if (finding) findings.push(finding)
    }
  }
  return findings
}

export function scanFocusOutline(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of style(files)) {
    const removed = findAll(file.source, /outline\s*:\s*(?:none|0)\b/gi)
    if (removed.length === 0) continue
    if (/:focus-visible\b|:focus\b/.test(file.source)) continue
    for (const match of removed) {
      findings.push(
        uiFinding({
          ruleId: UI_RULE_IDS.focusOutlineRemoved,
          file,
          line: match.line,
          message: "outline is removed without a :focus-visible replacement",
          evidence: match.text,
        }),
      )
    }
  }
  return findings
}

export function scanReducedMotion(files: readonly UiFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of [...style(files), ...markup(files)]) {
    if (!/@keyframes|animation\s*:/i.test(file.source)) continue
    if (/prefers-reduced-motion/i.test(file.source)) continue
    const match = findAll(file.source, /@keyframes\s+([A-Za-z_-][\w-]*)|animation(?:-name)?\s*:\s*([^;}\n]+)/i)[0]
    if (!match) continue
    findings.push(
      uiFinding({
        ruleId: UI_RULE_IDS.reducedMotionMissing,
        file,
        line: match.line,
        message: "animation is defined without a prefers-reduced-motion fallback",
        evidence: match.text,
      }),
    )
  }
  return findings
}

