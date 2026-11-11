/** Markdown detectors: relative broken links and stale repository references. */

import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { AuditFinding } from "../../../finding"
import { isAuditArtifactTarget } from "../../../artifacts"
import { IGNORED_DIRS } from "../../../capability"
import { workspacePackageRoots } from "../paths"
import { hasTrackedPath, repoRelative } from "../tracked"
import { emit, matches, type ScanContext } from "./shared"

const INLINE_LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const REFERENCE_DEFINITION = /^\s*\[[^\]]+\]:\s*(\S+)/gm
const CODE_REFERENCE = /`([^`\n]+)`/g
const ROOT_REFERENCE = /^(?:docs|packages|packaging|scripts|src|test|tests|\.nocowboy)\/[\w./-]+$/

function existsAt(context: ScanContext, target: string): boolean {
  const clean = target.split("#")[0].split("?")[0]
  if (clean === "") return true
  let decoded = clean
  try {
    decoded = decodeURIComponent(clean)
  } catch {
    // Keep the raw target when it is not valid percent-encoding.
  }
  const absolute = decoded.startsWith("/")
    ? join(context.root, decoded.slice(1))
    : resolve(dirname(join(context.root, context.path)), decoded)
  return existsIn(context, absolute)
}

/**
 * File-system existence for tests; tracked existence in a real repository.
 *
 * A report artifact this engine writes is always satisfied: the run itself
 * produces `docs/audit/<date>-project-audit.{md,json,sarif.json}`, so its
 * presence, git-trackedness or absence must not decide the finding set. The
 * check is by path (before any filesystem or git probe), so a tree with and a
 * tree without the generated artifact yield identical findings and bytes.
 */
function existsIn(context: ScanContext, absolute: string): boolean {
  const rel = repoRelative(context.root, absolute)
  if (rel !== undefined && isAuditArtifactTarget(rel)) return true
  if (!context.tracked) return existsSync(absolute)
  if (rel === undefined) return false
  return hasTrackedPath(context.tracked, rel)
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
    if (existsAt(context, target)) continue
    findings.push(
      emit(context, "asset/markdown-broken-link", link.offset, `relative link target does not exist: ${target}`, [link.raw], target),
    )
  }
  return findings
}

/**
 * References into dependency/build/runtime trees are documented paths, not
 * repository sources: they appear and disappear with a run (`.nocowboy/audit`,
 * `node_modules`, `dist`). Checking them makes the assets baseline flaky.
 */
function isRuntimeReference(reference: string): boolean {
  return reference.split("/").some((segment) => IGNORED_DIRS.has(segment))
}

function staleReferenceFindings(context: ScanContext, packageRoots: readonly string[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const roots = [context.root, ...packageRoots]
  for (const match of matches(context.source, CODE_REFERENCE)) {
    const reference = match[1].trim()
    if (!ROOT_REFERENCE.test(reference) || /[<>*{}$]/.test(reference)) continue
    if (isRuntimeReference(reference)) continue
    // Docs write package-relative paths (`src/…`, `test/…`) as often as
    // repo-root paths. Resolve against the repo root AND every workspace
    // package root; only a reference that resolves nowhere is stale.
    if (roots.some((root) => existsIn(context, join(root, reference)))) continue
    findings.push(
      emit(context, "asset/markdown-stale-reference", match.index, `backticked repository path does not exist: ${reference}`, [reference], reference),
    )
  }
  return findings
}

export function scanMarkdown(context: ScanContext): AuditFinding[] {
  return [...brokenLinkFindings(context), ...staleReferenceFindings(context, workspacePackageRoots(context.root))]
}
