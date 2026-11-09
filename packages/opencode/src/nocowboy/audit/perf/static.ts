/**
 * Static performance checks on markup and stylesheets.
 *
 * These are the performance defects provable from the source declaration
 * alone, without a measurement: an image with no intrinsic box to reserve (a
 * layout-shift cause), a web font with no `font-display` (invisible text or a
 * swap shift), and a render-blocking classic script in `<head>`.
 *
 * They are `hypothesis` findings: the declaration is proven, the runtime effect
 * is not. Each has a clean counterpart in the test corpus, so a quiet rule is
 * evidence rather than silence by construction.
 *
 * Pure: reads the texts handed in.
 */

import { createFinding, type AuditFinding } from "../finding"
import { balancedRegion, lineAt } from "../contract/text"
import { extensionOf, normalizePath, type SourceFile } from "../contract/domain/source"
import { PERF_RULE_IDS, PERF_RULE_VERSION } from "./types"

const TRUNCATE = 160

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > TRUNCATE ? `${flat.slice(0, TRUNCATE - 1)}…` : flat
}

/** Blank out HTML comments without moving any offset (newlines are kept). */
function maskHtmlComments(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "))
}

function hasAttribute(tag: string, name: string): boolean {
  return new RegExp(`\\s${name}\\s*=`, "i").test(tag)
}

function attributeValue(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))
  if (!match) return undefined
  return (match[1] ?? match[2] ?? match[3] ?? "").trim()
}

/** `<img>` tags that render a box with no intrinsic dimensions and no aspect ratio. */
function imageFindings(path: string, source: string): AuditFinding[] {
  const masked = maskHtmlComments(source)
  const findings: AuditFinding[] = []
  for (const match of masked.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0]
    const index = match.index ?? 0
    const src = attributeValue(tag, "src")
    // A template placeholder or an empty source renders nothing to shift.
    if (src === undefined || src === "" || src.includes("{{") || src.includes("<%")) continue
    const style = attributeValue(tag, "style") ?? ""
    if (/aspect-ratio\s*:/i.test(style)) continue
    const missing = [!hasAttribute(tag, "width") ? "width" : undefined, !hasAttribute(tag, "height") ? "height" : undefined].filter(
      (item): item is string => item !== undefined,
    )
    if (missing.length === 0) continue
    const line = lineAt(source, index)
    findings.push(
      createFinding({
        language: "html",
        ruleId: PERF_RULE_IDS.imgWithoutDimensions,
        ruleVersion: PERF_RULE_VERSION,
        severity: "warning",
        confidence: "hypothesis",
        detector: "deterministic",
        path,
        line,
        symbol: `img:${clip(tag)}`,
        evidence: [
          `${path}:${line} — ${clip(tag)}`,
          `missing: ${missing.join(" and ")} attribute(s)`,
          "an intrinsic width/height or an inline aspect-ratio reserves the box before the image loads",
        ],
        repro: `open ${path}:${line} and add width/height attributes (or an aspect-ratio) to the image`,
        message: `<img> without ${missing.join("/")} at ${path}:${line}: layout shift risk (CLS)`,
      }),
    )
  }
  return findings
}

/** Classic scripts inside `<head>` that are neither async, deferred nor modules. */
function renderBlockingFindings(path: string, source: string): AuditFinding[] {
  const masked = maskHtmlComments(source)
  const head = masked.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)
  if (!head || head.index === undefined) return []
  const body = head[1] ?? ""
  const bodyStart = head.index + head[0].indexOf(">") + 1
  const findings: AuditFinding[] = []
  for (const match of body.matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0]
    if (!hasAttribute(tag, "src")) continue
    if (/\basync\b/i.test(tag) || /\bdefer\b/i.test(tag)) continue
    if (/\btype\s*=\s*(?:"module"|'module'|module)(?=\s|>)/i.test(tag)) continue
    const index = bodyStart + (match.index ?? 0)
    const line = lineAt(source, index)
    findings.push(
      createFinding({
        language: "html",
        ruleId: PERF_RULE_IDS.renderBlockingScript,
        ruleVersion: PERF_RULE_VERSION,
        severity: "warning",
        confidence: "hypothesis",
        detector: "deterministic",
        path,
        line,
        symbol: `script:${clip(tag)}`,
        evidence: [
          `${path}:${line} — ${clip(tag)}`,
          "script in <head> without async, defer or type=\"module\"",
          "a classic head script blocks first paint until it is fetched and executed",
        ],
        repro: `open ${path}:${line} and add defer (or type="module", or move the script out of <head>)`,
        message: `render-blocking script in <head> at ${path}:${line}: no async, defer or module`,
      }),
    )
  }
  return findings
}

/** `@font-face` blocks with no `font-display` descriptor. */
function fontDisplayFindings(path: string, source: string): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of source.matchAll(/@font-face\b/gi)) {
    const index = match.index ?? 0
    const open = source.indexOf("{", index)
    if (open === -1) continue
    const block = balancedRegion(source, open, { open: "{", close: "}" })
    if (!block) continue
    if (/font-display\s*:/i.test(block)) continue
    const family = block.match(/font-family\s*:\s*([^;}\n]+)/i)?.[1]?.trim()
    const line = lineAt(source, index)
    findings.push(
      createFinding({
        language: "css",
        ruleId: PERF_RULE_IDS.fontDisplayMissing,
        ruleVersion: PERF_RULE_VERSION,
        severity: "warning",
        confidence: "hypothesis",
        detector: "deterministic",
        path,
        line,
        symbol: `font-face:${family ?? line}`,
        evidence: [
          `${path}:${line} — @font-face${family ? ` ${family}` : ""}`,
          "descriptor absent: font-display",
          "without font-display the browser either hides text while the font loads or swaps it late, shifting layout",
        ],
        repro: `open ${path}:${line} and add font-display: swap (or optional) to the @font-face block`,
        message: `@font-face${family ? ` "${family}"` : ""} without font-display at ${path}:${line}`,
      }),
    )
  }
  return findings
}

interface PerfStaticResult {
  findings: AuditFinding[]
  /** HTML files read. */
  htmlFiles: number
  /** Stylesheets read. */
  cssFiles: number
}

/** Scan markup and stylesheets for declaration-proven performance defects. */
export function scanPerformanceSources(files: readonly SourceFile[]): PerfStaticResult {
  const findings: AuditFinding[] = []
  let htmlFiles = 0
  let cssFiles = 0
  for (const file of files) {
    const path = normalizePath(file.path)
    const extension = extensionOf(path)
    if (extension === "html" || extension === "htm") {
      htmlFiles += 1
      findings.push(...imageFindings(path, file.source), ...renderBlockingFindings(path, file.source))
      continue
    }
    if (extension === "css") {
      cssFiles += 1
      findings.push(...fontDisplayFindings(path, file.source))
    }
  }
  return { findings, htmlFiles, cssFiles }
}
