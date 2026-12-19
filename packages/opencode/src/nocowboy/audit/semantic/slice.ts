/**
 * Knowledge-graph slice for a semantic audit of one subsystem.
 *
 * A semantic pass never receives whole files. The deterministic core already
 * parsed the repository, so the only input it needs is structure: the symbols
 * the subsystem declares, the calls and imports that connect them, and the
 * deterministic findings already known for the same zone. This module builds
 * exactly that, bounded so a hub file cannot turn one prompt into a whole-file
 * dump.
 *
 * The builder is pure: it reads a supplied `GraphSnapshot` and a supplied
 * finding list, never the filesystem. `path` and `line` in the deterministic
 * findings are the only line-level detail that crosses into the prompt.
 */

import { IGNORED_DIRS } from "../capability"
import type { AuditFinding } from "../finding"
import type { GraphSnapshot } from "../../knowledge-graph/provider"
import type { ContextBundle } from "../context/types"

export const DEFAULT_MAX_SLICE_SYMBOLS = 200
export const DEFAULT_MAX_SLICE_EDGES = 200

export interface SemanticSliceLimits {
  maxSymbols?: number
  maxEdges?: number
}

export interface SliceSymbol {
  /** Graph node id, normally `path#name`. */
  id: string
  name: string
  path: string
}

export interface SliceEdge {
  from: string
  to: string
  confidence: "exact" | "heuristic"
}

export interface SemanticSlice {
  subsystem: string
  language: string
  /** Zone files, repo-relative, posix, sorted. */
  files: string[]
  symbols: SliceSymbol[]
  callEdges: SliceEdge[]
  importEdges: SliceEdge[]
  /** Deterministic findings inside the zone (semantic findings are excluded). */
  findings: AuditFinding[]
  /** Bounded source context assembled for this subsystem, when the caller supplies one. */
  context?: ContextBundle
  /** Total items before the per-kind limit; `truncated` is true when a cap hit. */
  stats: {
    symbols: number
    callEdges: number
    importEdges: number
    findings: number
    truncated: boolean
  }
}

interface BuildSemanticSliceOptions {
  subsystem: string
  language: string
  /** Zone files. Normalized to posix and filtered against ignored directories. */
  files: readonly string[]
  graph?: GraphSnapshot
  /** Existing findings; only deterministic ones within the zone are kept. */
  findings?: readonly AuditFinding[]
  /** Assembled source context; carried verbatim so the prompt sees the same bytes the hash covers. */
  context?: ContextBundle
  limits?: SemanticSliceLimits
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

/**
 * Whether a path belongs to the semantic zone. Directories the audit never
 * scans (harness worktrees under `.nocowboy/`, dependencies, build output) are
 * rejected even when a caller passes them explicitly.
 */
export function isSemanticScopePath(path: string): boolean {
  const normalized = toPosix(path).trim()
  if (!normalized) return false
  return !normalized.split("/").some((segment) => IGNORED_DIRS.has(segment))
}

/** The file part of a graph node id (`path#symbol` -> `path`, `path` -> `path`). */
export function fileOfNode(id: string): string {
  const hash = id.indexOf("#")
  return hash === -1 ? id : id.slice(0, hash)
}

function limit<T>(items: readonly T[], max: number): { items: T[]; truncated: boolean } {
  if (items.length <= max) return { items: [...items], truncated: false }
  return { items: items.slice(0, max), truncated: true }
}

function edgeOf(edge: GraphSnapshot["edges"][number]): SliceEdge {
  return { from: edge.from, to: edge.to, confidence: edge.confidence }
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && value !== undefined && value > 0 ? value : fallback
}

function sliceSymbols(graph: GraphSnapshot | undefined, fileSet: ReadonlySet<string>): SliceSymbol[] {
  const allSymbols: SliceSymbol[] = []
  for (const node of graph?.nodes ?? []) {
    if (node.kind !== "symbol" || !node.name || !fileSet.has(node.path)) continue
    allSymbols.push({ id: node.id, name: node.name, path: node.path })
  }
  allSymbols.sort((left, right) => left.path.localeCompare(right.path) || left.name.localeCompare(right.name))
  return allSymbols
}

function sliceEdges(
  graph: GraphSnapshot | undefined,
  fileSet: ReadonlySet<string>,
): { calls: SliceEdge[]; imports: SliceEdge[] } {
  const calls: SliceEdge[] = []
  const imports: SliceEdge[] = []
  for (const edge of graph?.edges ?? []) {
    if (edge.kind !== "call" && edge.kind !== "import") continue
    const touchesZone = fileSet.has(fileOfNode(edge.from)) || fileSet.has(fileOfNode(edge.to))
    if (!touchesZone) continue
    if (edge.kind === "call") calls.push(edgeOf(edge))
    else imports.push(edgeOf(edge))
  }
  return { calls, imports }
}

/**
 * Build the agent input for one subsystem: symbols, call edges, import edges
 * and the deterministic findings whose path is inside the zone. File contents
 * are never read and never appear in the result.
 */
export function buildSemanticSlice(options: BuildSemanticSliceOptions): SemanticSlice {
  const files = [...new Set(options.files.map(toPosix).map((file) => file.trim()).filter(isSemanticScopePath))].sort()
  const fileSet = new Set(files)
  const graph = options.graph
  const maxSymbols = normalizeLimit(options.limits?.maxSymbols, DEFAULT_MAX_SLICE_SYMBOLS)
  const maxEdges = normalizeLimit(options.limits?.maxEdges, DEFAULT_MAX_SLICE_EDGES)

  const allSymbols = sliceSymbols(graph, fileSet)
  const { calls: allCalls, imports: allImports } = sliceEdges(graph, fileSet)
  const edgeOrder = (left: SliceEdge, right: SliceEdge) =>
    left.from.localeCompare(right.from) || left.to.localeCompare(right.to) || left.confidence.localeCompare(right.confidence)
  allCalls.sort(edgeOrder)
  allImports.sort(edgeOrder)

  const zoneFindings = (options.findings ?? [])
    .filter((finding) => finding.detector !== "semantic" && fileSet.has(toPosix(finding.path)))
    .slice()
    .sort(
      (left, right) =>
        left.path.localeCompare(right.path) || left.line - right.line || left.ruleId.localeCompare(right.ruleId),
    )

  const symbols = limit(allSymbols, maxSymbols)
  const callEdges = limit(allCalls, maxEdges)
  const importEdges = limit(allImports, maxEdges)

  return {
    subsystem: options.subsystem,
    language: options.language.trim().toLowerCase() || "unknown",
    files,
    symbols: symbols.items,
    callEdges: callEdges.items,
    importEdges: importEdges.items,
    findings: zoneFindings,
    ...(options.context ? { context: options.context } : {}),
    stats: {
      symbols: allSymbols.length,
      callEdges: allCalls.length,
      importEdges: allImports.length,
      findings: zoneFindings.length,
      truncated: symbols.truncated || callEdges.truncated || importEdges.truncated || (options.context?.budget.truncated ?? false),
    },
  }
}
