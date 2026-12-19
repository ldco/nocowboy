/**
 * Audit report artifacts are never audit input.
 *
 * Every report this engine writes is also a file in the audited tree. Reading
 * it back would make two identical runs disagree: the second run would count
 * the first run's markdown, JSON and SARIF as a source file, as an API config,
 * as a database manifest and as a documentation asset. That breaks the
 * byte-for-byte guarantee the report makes, so the walkers ask this module
 * first and skip what it recognises.
 *
 * Detection is by content, not by path or name, because `--output` accepts any
 * path: the conventional `docs/audit/` directory, a custom output and a
 * committed example artifact are excluded alike.
 *
 * Pure except for the filesystem probe in `isAuditArtifactPath`.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"

const REPORT_TITLE = "# NoCowboy "

function extensionOf(path: string): string {
  const slash = path.lastIndexOf("/")
  const base = slash === -1 ? path : path.slice(slash + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
}

/**
 * Whether a file's text is an artifact this engine wrote: a report sidecar
 * (`variant` + `layer` + `date` + `confirmed`), a SARIF log this engine emitted
 * (`version 2.1.0` with `runs`), or a report document.
 */
function isReportSidecar(value: Record<string, unknown>): boolean {
  return (
    ["release", "full", "completion"].includes(value.variant as string) &&
    typeof value.layer === "string" &&
    typeof value.date === "string" &&
    Array.isArray(value.confirmed)
  )
}

function isSarifRunLog(value: Record<string, unknown>): boolean {
  const runs = value.runs
  return value.version === "2.1.0" && Array.isArray(runs) && runs.length > 0
}

function isJsonAuditArtifact(source: string): boolean {
  if (!source.trimStart().startsWith("{")) return false
  const maybeReport = source.includes("\"variant\"") && source.includes("\"layer\"")
  const maybeSarif = source.includes("2.1.0") && source.includes("\"runs\"")
  if (!maybeReport && !maybeSarif) return false
  try {
    const value = JSON.parse(source) as Record<string, unknown>
    return isReportSidecar(value) || isSarifRunLog(value)
  } catch {
    return false
  }
}

export function isAuditArtifact(path: string, source: string): boolean {
  const extension = extensionOf(path)
  if (extension === "json") return isJsonAuditArtifact(source)
  if (extension === "md") return source.startsWith(REPORT_TITLE) && source.includes("audit report")
  return false
}

/**
 * Filesystem probe for a walker that has only a path. Only `.md` and `.json`
 * can be an artifact, so no other file is opened.
 */
export function isAuditArtifactPath(root: string, path: string): boolean {
  const extension = extensionOf(path)
  if (extension !== "json" && extension !== "md") return false
  try {
    return isAuditArtifact(path, readFileSync(join(root, path), "utf-8"))
  } catch {
    return false
  }
}

/**
 * The conventional paths a published report is written to:
 * `docs/audit/<date>-project-audit.{md,json,sarif.json}`,
 * `docs/audit/<date>-completion-audit.{md,json,sarif.json}` and
 * `docs/releases/<version>-audit.md`.
 *
 * A path predicate, not a content probe, so it answers the same way whether
 * the artifact is present, untracked or not yet written. The markdown
 * reference rule uses it to keep the audit's own output a fixed point: a doc
 * that cites a report artifact is never "stale", because the run itself
 * writes that file — so a tree with the artifact and a tree without it produce
 * the same findings and the same rendered bytes.
 */
const AUDIT_ARTIFACT_TARGET = new RegExp(
  String.raw`^(?:docs/audit/\d{4}-\d{2}-\d{2}-(?:project|completion)-audit(?:\.sarif\.json|\.md|\.json)|docs/releases/[^/]+-audit\.md)$`,
)

/** Whether `path` (repo-relative) is one of the report artifacts this engine writes. */
export function isAuditArtifactTarget(path: string): boolean {
  return AUDIT_ARTIFACT_TARGET.test(path)
}
