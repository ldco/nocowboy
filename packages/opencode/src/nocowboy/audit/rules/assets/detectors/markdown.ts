/** Markdown detectors: relative broken links and stale repository references. */

import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { AuditFinding } from "../../../finding"
import { workspacePackageRoots } from "../paths"
import { emit, matches, type ScanContext } from "./shared"

const INLINE_LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const REFERENCE_DEFINITION = /^\s*\[[^\]]+\]:\s*(\S+)/gm
const CODE_REFERENCE = /`([^`\n]+)`/g
const ROOT_REFERENCE = /^(?:docs|packages|packaging|scripts|src|test|tests|\.nocowboy)\/[\w./-]+$/

function existsAt(root: string, path: string, target: string): boolean {
  const clean = target.split("#")[0].split("?")[0]
  if (clean === "") return true
  let decoded = clean
  try {
    decoded = decodeURIComponent(clean)
  } catch {
    // Keep the raw target when it is not valid percent-encoding.
  }
  const absolute = decoded.startsWith("/") ? join(root, decoded.slice(1)) : resolve(dirname(join(root, path)), decoded)
  return existsSync(absolute)
}

function linkTargets(context: ScanContext): Array<{ target: string; offset: number; raw: string }> {
  const links: Array<{ target: string; offset: number; raw: string }> = []
  for (const match of matches(context.source, INLINE_LINK)) {
    links.push({ target: match[1], offset: match.index, raw: match[0] })
  }
  for (const match of matches(context.source, REFERENCE_DEFINITION)) {
    links.push({ target: match[1], offset: match.index, raw: match[0].trim() })
  }
  return links
}

function brokenLinkFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const link of linkTargets(context)) {
    const target = link.target.trim()
    if (target === "" || target.startsWith("#")) continue
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue
    if (existsAt(context.root, context.path, target)) continue
    findings.push(
      emit(context, "asset/markdown-broken-link", link.offset, `relative link target does not exist: ${target}`, [link.raw], target),
    )
  }
  return findings
}

function staleReferenceFindings(context: ScanContext, packageRoots: readonly string[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const roots = [context.root, ...packageRoots]
  for (const match of matches(context.source, CODE_REFERENCE)) {
    const reference = match[1].trim()
    if (!ROOT_REFERENCE.test(reference) || /[<>*{}$]/.test(reference)) continue
    // Docs write package-relative paths (`src/…`, `test/…`) as often as
    // repo-root paths. Resolve against the repo root AND every workspace
    // package root; only a reference that resolves nowhere is stale.
    if (roots.some((root) => existsSync(join(root, reference)))) continue
    findings.push(
      emit(context, "asset/markdown-stale-reference", match.index, `backticked repository path does not exist: ${reference}`, [reference], reference),
    )
  }
  return findings
}

export function scanMarkdown(context: ScanContext): AuditFinding[] {
  return [...brokenLinkFindings(context), ...staleReferenceFindings(context, workspacePackageRoots(context.root))]
}
