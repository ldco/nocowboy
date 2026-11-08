/**
 * Web-security audit domain (OWASP ASVS 5.0 / Top 10 / CWE-SANS / NIST SSDF).
 *
 * The catalog is the registry source of truth for the domain; the adapters live
 * under `security/`. Every check emits the unified `AuditFinding` with its
 * ASVS/CWE references in the message and the evidence, so a report line is
 * traceable to the requirement it violates.
 *
 * None of these rules is registered as blocking in the shared merge gate:
 * promotion requires the shared clean-corpus policy (`precision/policy.ts`).
 * The domain advertises its own FP=0 list instead (`blockingEligible`), and the
 * domain test suite proves every advertised rule silent on a clean fixture.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { DomainRuleDescriptor } from "../contract/domain/types"
import { loadContractTree, type ContractFile } from "../contract/files"
import type { SourceFile } from "../contract/domain/source"
import { OWN_SECURITY_RULES, SECURITY_BLOCKING_CHECKS, analyzeSecurityFiles } from "./security/detect"
import { buildSecurityReport, renderSecuritySection } from "./security/report"
import { isDockerfilePath, normalizeSecurityPath } from "./security/probe"
import type { SecurityScanResult } from "./security/types"

export {
  analyzeSecurityFiles,
  categoryForSecurityRule,
  SECURITY_BLOCKING_CHECKS,
  SECURITY_RULE_DEFINITIONS,
} from "./security/detect"
export { buildSecurityReport, renderSecuritySection } from "./security/report"
export type {
  SecurityCategoryId,
  SecurityCategoryReport,
  SecurityCoverageEntry,
  SecurityFile,
  SecurityManualControl,
  SecurityReport,
  SecurityRuleDefinition,
  SecurityScanResult,
  SecurityUncheckedEntry,
} from "./security/types"
export type { SecurityScanOptions } from "./security/detect"

/** Rule version shared by the domain; the registry validates its semver. */
const RULE_VERSION = "1.0.0"

/**
 * Registry catalog for the security domain; appended to `CORE_RULES`.
 *
 * Checks are language-independent (`any`): the finding carries the audited
 * file's language, while the rule itself is a structural web-security check.
 */
export const SECURITY_RULES: readonly DomainRuleDescriptor[] = OWN_SECURITY_RULES.map((rule) => ({
  language: "any",
  id: rule.id,
  version: RULE_VERSION,
  scope: rule.scope,
  detector: rule.detector ?? "deterministic",
  autofixable: false,
  ...(rule.blockingEligible === true ? { blockingEligible: true } : {}),
}))

/** Extensions config/infra checks read beyond the contract tree defaults. */
const SECURITY_EXTENSIONS: readonly string[] = ["yaml", "yml", "json", "jsonc", "toml", "tf", "tfvars", "env", "ini", "conf", "properties"]

interface SecurityAuditOptions {
  /** Explicit file list (tests, diff scope); defaults to the whole tree. */
  files?: readonly string[]
  /** In-memory files; when present, `root` is not walked. */
  sources?: readonly SourceFile[]
}

/**
 * Documentation is outside the security scope: prose that names a metadata
 * endpoint or a default credential describes a threat, it is not a deployed
 * control. The audit report and the backlog live under `docs/`.
 */
function isDocumentationPath(path: string): boolean {
  const normalized = normalizeSecurityPath(path)
  return normalized.startsWith("docs/") || normalized.includes("/docs/")
}

/** Basenames read even though the contract tree does not classify them as text. */
function isSecurityExtraFile(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  return isDockerfilePath(path) || base === ".env" || base.startsWith(".env.") || base === "caddyfile"
}

function readSecurityFile(root: string, path: string): string {
  try {
    return readFileSync(join(root, path), "utf-8")
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`security audit cannot read ${path}: ${reason}`)
  }
}

function domainFiles(root: string, options: SecurityAuditOptions): SourceFile[] {
  if (options.sources) return options.sources.map((file) => ({ path: normalizeSecurityPath(file.path), source: file.source }))
  const tree = loadContractTree(root, { extraExtensions: SECURITY_EXTENSIONS })
  const filter = options.files ? new Set(options.files.map(normalizeSecurityPath)) : undefined
  const files: SourceFile[] = tree.files
    .filter((file: ContractFile) => !isDocumentationPath(file.path))
    .filter((file: ContractFile) => !filter || filter.has(normalizeSecurityPath(file.path)))
    .map((file: ContractFile) => ({ path: normalizeSecurityPath(file.path), source: file.source }))
  const seen = new Set(files.map((file) => file.path))
  for (const path of tree.paths) {
    if (seen.has(path) || isDocumentationPath(path) || !isSecurityExtraFile(path)) continue
    if (filter && !filter.has(normalizeSecurityPath(path))) continue
    files.push({ path, source: readSecurityFile(root, path) })
  }
  return files.sort((left, right) => left.path.localeCompare(right.path))
}

/** Read and analyze the security domain under `root`. */
export function runSecurityAudit(root: string, options: SecurityAuditOptions = {}): SecurityScanResult {
  return analyzeSecurityFiles(domainFiles(root, options))
}
