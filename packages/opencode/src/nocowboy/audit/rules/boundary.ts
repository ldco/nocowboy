/**
 * Trust-boundary validation rule.
 *
 * A boundary is where untrusted bytes cross into the process: HTTP, IPC, tool
 * arguments, MCP calls. The rule asks one question at every boundary — is the
 * input checked against a non-permissive schema before it is used? — and emits
 * a contract-valid `AuditFinding` with `file:line` when the answer is no.
 *
 * Design constraints:
 * - Deterministic: adapters parse declarations, they do not execute code.
 * - Language- and framework-aware: schema detection lives in adapters under
 *   `languages/boundary/`; an absent adapter is coverage, not a silent pass.
 * - Ratchet-friendly: `scripts/audit-boundary-baseline.json` accepts existing
 *   boundaries, so the rule can only get stricter.
 * - Exceptions are explicit: an allowlist entry is invalid without a written
 *   justification, and `parseBoundaryAllowlist` enforces that at load time.
 *
 * Pure except `scanBoundaryProject` and the baseline/allowlist file loaders.
 */

import { existsSync, readFileSync } from "node:fs"
import { extname, join } from "node:path"
import { createFinding, type AuditFinding, type FindingDetector } from "../finding"
import { loadBaseline, compareFindings, type BaselineComparison, type AuditBaseline } from "../baseline"
import { listAuditSourceFiles } from "../capability"
import { analyzeBoundaryFile, analyzeBoundaryFiles } from "../languages/boundary"
import {
  BOUNDARY_KINDS,
  type BoundaryFile,
  type BoundaryKind,
  type BoundarySchema,
  type BoundarySite,
  type BoundaryValidation,
  type UnsupportedBoundary,
} from "../languages/boundary/types"

/** Registry rule id. Registered for every language that has an adapter. */
export const BOUNDARY_RULE_ID = "boundary/unvalidated-input"
const BOUNDARY_RULE_VERSION = "1.0.0"
const BOUNDARY_SEVERITY = "critical" as const

/** Structural twin of the registry rule, kept local to avoid an import cycle. */
interface BoundaryCatalogRule {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

/** Rule catalog entries; append-only in `CORE_RULES`. */
export const BOUNDARY_RULES: readonly BoundaryCatalogRule[] = [
  {
    language: "typescript",
    id: BOUNDARY_RULE_ID,
    version: BOUNDARY_RULE_VERSION,
    scope: "{packages/opencode,pkg}/**/*.{ts,tsx,js,jsx,mjs,cjs} HTTP, IPC, tool args, MCP",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: "python",
    id: BOUNDARY_RULE_ID,
    version: BOUNDARY_RULE_VERSION,
    scope: "**/*.{py,pyi} FastAPI/pydantic HTTP boundaries",
    detector: "deterministic",
    autofixable: false,
  },
]

/** Tracked baseline for boundaries that predate the rule. */
export const BOUNDARY_BASELINE_PATH = "scripts/audit-boundary-baseline.json"

/** Allowlist with a mandatory justification per entry. */
export const BOUNDARY_ALLOWLIST_PATH = "scripts/audit-boundary-allowlist.json"

export interface BoundaryAllowlistEntry {
  /** Exact repository-relative path. */
  path: string
  /** Optional boundary kind filter. */
  kind?: BoundaryKind
  /** Optional symbol filter. */
  symbol?: string
  /** Written justification; a blank or trivial reason is rejected. */
  reason: string
}

interface BoundaryFrameworkCoverage {
  framework: string
  language: string
  supported: boolean
  sites: number
  findings: number
}

interface BoundaryCoverage {
  /** One entry per framework seen, supported or not. */
  frameworks: BoundaryFrameworkCoverage[]
  /** Frameworks that declared a boundary but have no adapter. */
  unsupported: UnsupportedBoundary[]
  /** Adapter ids used by this scan. */
  adapters: string[]
}

interface BoundaryScanResult {
  findings: AuditFinding[]
  sites: BoundarySite[]
  allowlisted: Array<{ site: BoundarySite; entry: BoundaryAllowlistEntry }>
  coverage: BoundaryCoverage
}

export class BoundaryAllowlistError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BoundaryAllowlistError"
  }
}

const MIN_REASON_LENGTH = 12

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "")
}

function isBoundaryKind(value: unknown): value is BoundaryKind {
  return typeof value === "string" && (BOUNDARY_KINDS as readonly string[]).includes(value)
}

/** Parse and validate an allowlist. Missing justifications fail loudly. */
export function parseBoundaryAllowlist(json: string): BoundaryAllowlistEntry[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new BoundaryAllowlistError(`invalid boundary allowlist JSON: ${reason}`)
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { allow?: unknown }).allow)
      ? (data as { allow: unknown[] }).allow
      : undefined
  if (!list) throw new BoundaryAllowlistError('expected an array or an object with an "allow" array')
  return list.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new BoundaryAllowlistError(`invalid boundary allowlist entry at index ${index}`)
    }
    const entry = item as Record<string, unknown>
    if (typeof entry.path !== "string" || entry.path.trim() === "") {
      throw new BoundaryAllowlistError(`boundary allowlist entry at index ${index} requires a path`)
    }
    if (entry.kind !== undefined && !isBoundaryKind(entry.kind)) {
      throw new BoundaryAllowlistError(`boundary allowlist entry at index ${index} has an invalid kind`)
    }
    if (entry.symbol !== undefined && (typeof entry.symbol !== "string" || entry.symbol.trim() === "")) {
      throw new BoundaryAllowlistError(`boundary allowlist entry at index ${index} has an invalid symbol`)
    }
    if (typeof entry.reason !== "string" || entry.reason.trim().length < MIN_REASON_LENGTH) {
      throw new BoundaryAllowlistError(
        `boundary allowlist entry at index ${index} requires a written justification of at least ${MIN_REASON_LENGTH} characters`,
      )
    }
    return {
      path: normalizePath(entry.path),
      ...(entry.kind !== undefined ? { kind: entry.kind as BoundaryKind } : {}),
      ...(typeof entry.symbol === "string" ? { symbol: entry.symbol.trim() } : {}),
      reason: entry.reason.trim(),
    }
  })
}

/** Load an allowlist; a missing file is an empty allowlist. */
export function loadBoundaryAllowlist(path: string): BoundaryAllowlistEntry[] {
  if (!existsSync(path)) return []
  return parseBoundaryAllowlist(readFileSync(path, "utf-8"))
}

function allowlistMatches(entry: BoundaryAllowlistEntry, site: BoundarySite): boolean {
  if (entry.path !== normalizePath(site.path)) return false
  if (entry.kind && entry.kind !== site.kind) return false
  if (entry.symbol && entry.symbol !== site.symbol) return false
  return true
}

function findingFor(site: BoundarySite): AuditFinding {
  return createFinding({
    language: site.language,
    ruleId: BOUNDARY_RULE_ID,
    ruleVersion: BOUNDARY_RULE_VERSION,
    severity: BOUNDARY_SEVERITY,
    confidence: "confirmed",
    detector: "deterministic",
    path: site.path,
    line: site.line,
    evidence: [
      site.evidence,
      `${site.kind} ${site.framework} boundary \`${site.symbol}\` accepts ${site.input}`,
      site.reason ?? "no schema validation point",
    ],
    repro: `scan ${site.path} with ${BOUNDARY_RULE_ID}`,
    message: `${site.kind} boundary \`${site.symbol}\` accepts ${site.input} without schema validation`,
    symbol: `${site.kind}:${site.symbol}`,
  })
}

function coverageOf(sites: readonly BoundarySite[], unsupported: readonly UnsupportedBoundary[], findings: readonly AuditFinding[]): BoundaryCoverage {
  const entries = new Map<string, BoundaryFrameworkCoverage>()
  for (const site of sites) {
    const key = `${site.language}\u0000${site.framework}`
    const entry = entries.get(key) ?? {
      framework: site.framework,
      language: site.language,
      supported: true,
      sites: 0,
      findings: 0,
    }
    entry.sites += 1
    entries.set(key, entry)
  }
  const findingIds = new Set(findings.map((finding) => finding.id))
  for (const site of sites) {
    if (site.validated) continue
    const key = `${site.language}\u0000${site.framework}`
    const entry = entries.get(key)
    if (entry && findingIds.has(findingFor(site).id)) entry.findings += 1
  }
  for (const site of unsupported) {
    const key = `${site.language}\u0000${site.framework}`
    const entry = entries.get(key) ?? {
      framework: site.framework,
      language: site.language,
      supported: false,
      sites: 0,
      findings: 0,
    }
    entry.sites += 1
    entry.supported = false
    entries.set(key, entry)
  }
  return {
    frameworks: [...entries.values()].sort(
      (left, right) => left.language.localeCompare(right.language) || left.framework.localeCompare(right.framework),
    ),
    unsupported: [...unsupported],
    adapters: ["typescript", "python"],
  }
}

/** Inventory of every boundary, schema and validation point in the given files. */
export function inventoryBoundaries(files: readonly BoundaryFile[]): {
  sites: BoundarySite[]
  schemas: BoundarySchema[]
  validations: BoundaryValidation[]
  unsupported: UnsupportedBoundary[]
} {
  return analyzeBoundaryFiles(files)
}

/** Analyze already-read files; the test seam. */
export function scanBoundaryFiles(
  files: readonly BoundaryFile[],
  options: { allowlist?: readonly BoundaryAllowlistEntry[] } = {},
): BoundaryScanResult {
  const sites: BoundarySite[] = []
  const unsupported: UnsupportedBoundary[] = []
  const seenPaths = new Set<string>()
  for (const file of files) {
    const path = normalizePath(file.path)
    if (seenPaths.has(path)) continue
    seenPaths.add(path)
    const analysis = analyzeBoundaryFile({ path, source: file.source })
    sites.push(...analysis.sites)
    unsupported.push(...analysis.unsupported)
  }
  const findings: AuditFinding[] = []
  const allowlisted: Array<{ site: BoundarySite; entry: BoundaryAllowlistEntry }> = []
  for (const site of sites) {
    if (site.validated) continue
    const entry = options.allowlist?.find((candidate) => allowlistMatches(candidate, site))
    if (entry) {
      allowlisted.push({ site, entry })
      continue
    }
    findings.push(findingFor(site))
  }
  return {
    findings,
    sites,
    allowlisted,
    coverage: coverageOf(sites, unsupported, findings),
  }
}

const BOUNDARY_HINT =
  /HttpApiEndpoint|Tool\.define|defineTool|ipcMain|parentPort|setRequestHandler|CallToolRequestSchema|registerTool|server\.tool|createServer|new\s+Koa|(?:app|router|server|fastify)\.(?:get|post|put|patch|delete|all|route)\(/

const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])

function isProductionPath(path: string): boolean {
  const segments = normalizePath(path).split("/")
  if (segments.some((segment) => ["test", "tests", "__tests__", "spec"].includes(segment))) return false
  return segments.every((segment) => segment !== "fixtures" && segment !== "fixture" && segment !== "__fixtures__")
}

/** Read every production boundary file under `root` and scan it. */
export function scanBoundaryProject(
  root: string,
  options: { allowlist?: readonly BoundaryAllowlistEntry[]; files?: readonly string[] } = {},
): BoundaryScanResult {
  const candidates = options.files ?? listAuditSourceFiles(root)
  const files: BoundaryFile[] = []
  for (const path of candidates) {
    if (!isProductionPath(path)) continue
    const extension = extname(path).toLowerCase()
    const isTs = TYPESCRIPT_EXTENSIONS.has(extension)
    // Unsupported-language files are parsed by the marker catalog, not the
    // TS/Python adapters; a file that disappears between walk and read is
    // skipped rather than crashing the audit.
    let source: string
    try {
      source = readFileSync(join(root, path), "utf-8")
    } catch {
      continue
    }
    if (isTs && !BOUNDARY_HINT.test(source)) continue
    files.push({ path, source })
  }
  return scanBoundaryFiles(files, options)
}

/** Compare a boundary scan against the tracked baseline. */
export function compareBoundaryBaseline(
  findings: readonly AuditFinding[],
  baseline: AuditBaseline,
): BaselineComparison {
  return compareFindings(findings, baseline)
}

export function loadBoundaryBaseline(path: string = BOUNDARY_BASELINE_PATH): AuditBaseline {
  return loadBaseline(path)
}
