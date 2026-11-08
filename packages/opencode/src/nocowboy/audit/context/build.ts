/**
 * Deterministic context assembly for one audited subsystem.
 *
 * The builder answers one question: what is the smallest set of source bytes a
 * reviewer needs to reason about this zone's logic? It answers in a fixed order
 * — changed files first, then their one-hop neighbours, then definitions and the
 * related tests/types/docs/config — and it stops at a byte budget instead of
 * trusting the caller to trim afterwards.
 *
 * Boundaries are absolute. A path outside `zone` never supplies source, even
 * when it is a changed file or a call target; it can only appear as a symbol id
 * in a chain. Secrets are redacted before accounting, and truncation is carried
 * in the bundle so the prompt can announce it.
 *
 * Pure over the injected reader; runs are reproducible byte-for-byte and the
 * hash excludes time.
 */

import { createHash } from "node:crypto"
import type { GraphSnapshot } from "../../knowledge-graph/provider"
import { isContextCandidate, isContextConfigPath } from "./reader"
import { renderAuditContext, renderContextDiff, renderContextSnippet } from "./render"
import { classifyFileBoundary, detectStackPackBoundaries } from "./stackpack"
import { redactSecrets } from "./secrets"
import {
  DEFAULT_CONTEXT_BUDGET,
  type BuildAuditContextOptions,
  type ContextBoundary,
  type ContextBudget,
  type ContextBundle,
  type ContextCallChain,
  type ContextDefinition,
  type ContextDiff,
  type ContextReason,
  type ContextSnippet,
  type StackPackBoundary,
} from "./types"

const MAX_DEFINITIONS = 120
const MAX_RELATED_PER_CATEGORY = 20
const MAX_CHAIN_VISITS = 400
const HOP_WINDOW_BEFORE = 19
const HOP_WINDOW_AFTER = 40

interface FileText {
  lines: string[]
}

interface SnippetCandidate {
  path: string
  reason: ContextReason
  startLine: number
  lines: string[]
  truncated: boolean
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

function fileOfNode(id: string): string {
  const hash = id.indexOf("#")
  return hash === -1 ? id : id.slice(0, hash)
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf-8")
}

function normalizeBudget(overrides: Partial<ContextBudget> | undefined): ContextBudget {
  const source = { ...DEFAULT_CONTEXT_BUDGET, ...overrides }
  const positive = (value: number, fallback: number): number => (Number.isInteger(value) && value > 0 ? value : fallback)
  return {
    maxBytes: positive(source.maxBytes, DEFAULT_CONTEXT_BUDGET.maxBytes),
    maxSnippets: positive(source.maxSnippets, DEFAULT_CONTEXT_BUDGET.maxSnippets),
    maxLinesPerSnippet: positive(source.maxLinesPerSnippet, DEFAULT_CONTEXT_BUDGET.maxLinesPerSnippet),
    maxCallChains: positive(source.maxCallChains, DEFAULT_CONTEXT_BUDGET.maxCallChains),
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const DECLARATION_KEYWORDS = "function|class|const|let|var|type|interface|enum|struct|fn|func|def|trait|impl|module|namespace"

/** First line declaring `name`, or -1. Textual and deterministic; never guessed for paths. */
function declarationLine(lines: readonly string[], name: string): number {
  if (!name) return -1
  const pattern = new RegExp(
    `(?:^|[^A-Za-z0-9_$])(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:${DECLARATION_KEYWORDS})\\s+${escapeRegExp(name)}\\b`,
  )
  return lines.findIndex((line) => pattern.test(line))
}

function baseStem(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1)
  const dot = base.indexOf(".")
  return (dot === -1 ? base : base.slice(0, dot)).toLowerCase()
}

function buildCallChains(
  graph: GraphSnapshot | undefined,
  changed: ReadonlySet<string>,
  zone: ReadonlySet<string>,
  maxChains: number,
): ContextCallChain[] {
  if (!graph) return []
  const callEdges = graph.edges.filter((edge) => edge.kind === "call" && zone.has(fileOfNode(edge.from)) && zone.has(fileOfNode(edge.to)))
  const byFrom = new Map<string, typeof callEdges>()
  for (const edge of callEdges) {
    const list = byFrom.get(edge.from)
    if (list) list.push(edge)
    else byFrom.set(edge.from, [edge])
  }
  for (const list of byFrom.values()) list.sort((left, right) => left.to.localeCompare(right.to))

  const symbols = graph.nodes
    .filter((node) => node.kind === "symbol" && zone.has(node.path) && node.name)
    .map((node) => node.id)
    .sort()
  const starts = symbols.filter((id) => changed.has(fileOfNode(id)))
  const roots = starts.length > 0 ? starts : symbols

  const chains = new Map<string, ContextCallChain>()
  let visits = 0
  const walk = (node: string, path: string[], confidence: "exact" | "heuristic"): void => {
    if (visits >= MAX_CHAIN_VISITS) return
    if (path.length >= 3) return
    for (const edge of byFrom.get(node) ?? []) {
      if (path.includes(edge.to)) continue
      visits += 1
      const nextConfidence = confidence === "exact" && edge.confidence === "exact" ? "exact" : "heuristic"
      const next = [...path, edge.to]
      const key = next.join("\u0000")
      if (!chains.has(key)) chains.set(key, { nodes: next, confidence: nextConfidence })
      walk(edge.to, next, nextConfidence)
    }
  }
  for (const root of roots) walk(root, [root], "exact")

  return [...chains.values()]
    .sort((left, right) => left.nodes.join("\u0000").localeCompare(right.nodes.join("\u0000")))
    .slice(0, maxChains)
}

/**
 * Assemble the bounded context. The result is the prompt's source truth: every
 * later step (rendering, hashing, caching) reads this object, not the reader.
 */
export function buildAuditContext(options: BuildAuditContextOptions): ContextBundle {
  const budget = normalizeBudget(options.budget)
  const zone = [...new Set(options.zone.map(toPosix).filter(isContextCandidate))].sort()
  const zoneSet = new Set(zone)
  const changed = [...new Set((options.changed ?? zone).map(toPosix))]
    .filter((path) => zoneSet.has(path))
    .sort()
  const changedSet = new Set(changed)

  const texts = new Map<string, FileText | undefined>()
  const unreadable = new Set<string>()
  const textOf = (path: string): FileText | undefined => {
    if (texts.has(path)) return texts.get(path)
    const source = options.reader.read(path)
    const value = source === undefined ? undefined : { lines: redactSecrets(source).text.split("\n") }
    if (value === undefined) unreadable.add(path)
    texts.set(path, value)
    return value
  }

  const boundaries: StackPackBoundary[] = [
    ...(options.boundaries ?? detectStackPackBoundaries(options.reader)),
  ]

  const candidates: SnippetCandidate[] = []
  const usedPaths = new Set<string>()

  const snippetOf = (
    path: string,
    reason: ContextReason,
    startIndex: number,
    lineCount: number,
  ): SnippetCandidate | undefined => {
    const text = textOf(path)
    if (!text || text.lines.length === 0) return undefined
    const start = Math.max(0, Math.min(startIndex, text.lines.length - 1))
    const end = Math.min(text.lines.length, start + lineCount)
    const lines = text.lines.slice(start, end)
    if (lines.every((line) => line.trim() === "")) return undefined
    return {
      path,
      reason,
      startLine: start + 1,
      lines,
      truncated: end < text.lines.length,
    }
  }

  // 1. Changed files: the whole window, capped by the per-snippet line limit.
  for (const path of changed) {
    const candidate = snippetOf(path, "changed", 0, budget.maxLinesPerSnippet)
    if (candidate) {
      candidates.push(candidate)
      usedPaths.add(path)
    }
  }

  // 2. One hop: call/import neighbours that are themselves inside the zone.
  const hopFiles = new Set<string>()
  if (options.graph) {
    const edges = options.graph.edges.filter(
      (edge) =>
        (edge.kind === "call" || edge.kind === "import") &&
        changedSet.has(fileOfNode(edge.from)) &&
        zoneSet.has(fileOfNode(edge.to)) &&
        !changedSet.has(fileOfNode(edge.to)),
    )
    for (const edge of edges) hopFiles.add(fileOfNode(edge.to))
  }
  const hopSorted = [...hopFiles].sort()
  for (const path of hopSorted) {
    if (usedPaths.has(path)) continue
    const text = textOf(path)
    if (!text) continue
    const names = options.graph
      ? options.graph.edges
          .filter((edge) => edge.kind === "call" && fileOfNode(edge.to) === path)
          .map((edge) => {
            const hash = edge.to.indexOf("#")
            return hash === -1 ? "" : edge.to.slice(hash + 1)
          })
          .filter((name) => name !== "")
          .sort()
      : []
    const line = names.map((name) => declarationLine(text.lines, name)).find((index) => index >= 0) ?? -1
    const start = line >= 0 ? Math.max(0, line - HOP_WINDOW_BEFORE) : 0
    const count = line >= 0 ? HOP_WINDOW_BEFORE + HOP_WINDOW_AFTER + 1 : budget.maxLinesPerSnippet
    const candidate = snippetOf(path, "hop", start, Math.min(count, budget.maxLinesPerSnippet))
    if (candidate) {
      candidates.push(candidate)
      usedPaths.add(path)
    }
  }

  // 3. Definitions: metadata for every zone symbol, bounded.
  const definitionsFromGraph: ContextDefinition[] = (options.graph?.nodes ?? [])
    .filter((node) => node.kind === "symbol" && zoneSet.has(node.path) && node.name)
    .map((node) => ({ id: node.id, name: node.name ?? "", path: node.path }))
    .sort((left, right) => left.path.localeCompare(right.path) || left.name.localeCompare(right.name))
    .slice(0, MAX_DEFINITIONS)

  const changedDirs = new Set(changed.map((path) => path.slice(0, Math.max(0, path.lastIndexOf("/")))))
  const changedStems = new Set(changed.map(baseStem).filter((stem) => stem !== "" && stem !== "index"))
  const listed = [...new Set(options.reader.list().map(toPosix))].sort()

  const related = (reason: ContextReason, predicate: (path: string) => boolean): void => {
    let accepted = 0
    for (const path of listed) {
      if (accepted >= MAX_RELATED_PER_CATEGORY) return
      if (zoneSet.has(path) && changedSet.has(path)) continue
      if (usedPaths.has(path)) continue
      if (!isContextCandidate(path)) continue
      if (!predicate(path)) continue
      const candidate = snippetOf(path, reason, 0, budget.maxLinesPerSnippet)
      if (!candidate) continue
      candidates.push(candidate)
      usedPaths.add(path)
      accepted += 1
    }
  }

  related("type", (path) => {
    const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
    const dir = path.slice(0, Math.max(0, path.lastIndexOf("/")))
    if (!changedDirs.has(dir)) return false
    const stem = baseStem(base)
    return stem === "types" || stem === "type" || base.endsWith(".d.ts")
  })
  related("test", (path) => {
    const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
    const isTest = /\.(?:test|spec)\.[^.]+$/.test(base) || /^(?:test_.+|.+_test)\.[^.]+$/.test(base)
    if (!isTest) return false
    const inTestDir = /(?:^|\/)(?:test|tests|__tests__)\//.test(path)
    for (const stem of changedStems) {
      if (base.startsWith(`${stem}.test.`) || base.startsWith(`${stem}.spec.`)) return true
      if (base.startsWith(`test_${stem}.`) || base.startsWith(`${stem}_test.`)) return true
      if (inTestDir && baseStem(path) === stem) return true
    }
    return false
  })
  related("doc", (path) => {
    const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
    const isDoc = base.endsWith(".md") || base.endsWith(".mdx") || base.endsWith(".markdown") || base.endsWith(".rst") || base.endsWith(".adoc")
    if (!isDoc || !path.startsWith("docs/")) return false
    const lower = path.toLowerCase()
    const subsystem = options.subsystem.trim().toLowerCase()
    if (subsystem.length >= 4 && lower.includes(subsystem)) return true
    return [...changedStems].some((stem) => lower.includes(stem))
  })
  related("config", (path) => isContextConfigPath(path))

  // Budget: accept in selection order, trim the last fitting snippet, then
  // rebalance the whole rendered section (metadata included) so `usedBytes`
  // describes what the prompt actually receives.
  let snippets: ContextSnippet[] = []
  let diffs: ContextDiff[] = []
  let definitions: ContextDefinition[] = definitionsFromGraph
  const dropped: string[] = []
  let truncated = false
  let sourceBytes = 0

  const placeSnippet = (candidate: SnippetCandidate): void => {
    if (snippets.length >= budget.maxSnippets) {
      dropped.push(candidate.path)
      truncated = true
      return
    }
    let lines = candidate.lines
    let snippet: ContextSnippet = {
      path: candidate.path,
      reason: candidate.reason,
      startLine: candidate.startLine,
      endLine: candidate.startLine + lines.length - 1,
      lines,
      truncated: candidate.truncated,
    }
    let size = byteLength(renderContextSnippet(snippet)) + 1
    if (sourceBytes + size > budget.maxBytes) {
      truncated = true
      while (lines.length > 0 && sourceBytes + size > budget.maxBytes) {
        lines = lines.slice(0, -1)
        snippet = { ...snippet, lines, endLine: candidate.startLine + lines.length - 1, truncated: true }
        size = byteLength(renderContextSnippet(snippet)) + 1
      }
      if (lines.length === 0) {
        dropped.push(candidate.path)
        return
      }
    }
    snippets.push(snippet)
    sourceBytes += size
  }

  for (const candidate of candidates.filter((entry) => entry.reason === "changed")) placeSnippet(candidate)

  const diffInputs = [...(options.diff ?? [])].sort((left, right) => toPosix(left.path).localeCompare(toPosix(right.path)))
  for (const input of diffInputs) {
    const path = toPosix(input.path)
    if (!zoneSet.has(path)) continue
    const redacted = redactSecrets(input.text).text
    const lines = redacted.split("\n")
    let diff: ContextDiff = { path, text: redacted, truncated: false }
    let size = byteLength(renderContextDiff(diff)) + 1
    if (sourceBytes + size > budget.maxBytes) {
      truncated = true
      const kept = [...lines]
      while (kept.length > 0 && sourceBytes + size > budget.maxBytes) {
        kept.pop()
        diff = { path, text: kept.join("\n"), truncated: true }
        size = byteLength(renderContextDiff(diff)) + 1
      }
      if (kept.length === 0) {
        dropped.push(`diff:${path}`)
        continue
      }
    }
    diffs.push(diff)
    sourceBytes += size
  }

  for (const candidate of candidates.filter((entry) => entry.reason !== "changed")) placeSnippet(candidate)

  let callChains = buildCallChains(options.graph, changedSet, zoneSet, budget.maxCallChains)
  const language = options.language.trim().toLowerCase() || "unknown"
  let usedBytes = 0

  const assemble = (): ContextBundle => {
    const fileBoundaries: ContextBoundary[] = [...new Set(snippets.map((snippet) => snippet.path).filter((path) => zoneSet.has(path)))]
      .sort()
      .map((path) => ({ path, role: classifyFileBoundary(path, boundaries, textOf(path)?.lines.join("\n")) }))
    const included = (reason: ContextReason): string[] =>
      snippets.filter((snippet) => snippet.reason === reason).map((snippet) => snippet.path).sort()
    const payload = {
      version: 1,
      subsystem: options.subsystem,
      language,
      zoneFiles: zone,
      snippets: snippets.map((snippet) => [snippet.path, snippet.reason, snippet.startLine, snippet.endLine, snippet.lines, snippet.truncated]),
      callChains: callChains.map((chain) => [chain.nodes, chain.confidence]),
      definitions: definitions.map((definition) => [definition.id, definition.name, definition.path]),
      diffs: diffs.map((diff) => [diff.path, diff.text, diff.truncated]),
      unreadable: [...unreadable].sort(),
      tests: included("test"),
      docs: included("doc"),
      config: included("config"),
      boundaries: boundaries.map((boundary) => [boundary.stack, boundary.known]),
      fileBoundaries: fileBoundaries.map((entry) => [entry.path, entry.role]),
      budget: { maxBytes: budget.maxBytes, usedBytes, truncated, dropped },
    }
    const hash = createHash("sha256").update(JSON.stringify(payload)).digest("hex")
    return {
      subsystem: options.subsystem,
      language,
      zoneFiles: zone,
      snippets,
      callChains,
      definitions,
      diffs,
      unreadable: [...unreadable].sort(),
      tests: included("test"),
      docs: included("doc"),
      config: included("config"),
      boundaries,
      fileBoundaries,
      budget: { maxBytes: budget.maxBytes, usedBytes, truncated, dropped },
      hash,
    }
  }

  // Enforce the budget on the full rendered section. Lowest-priority material is
  // dropped first (config/doc/test/type/hop snippets, then diffs, definitions,
  // chains) so the changed zone survives longest. Every drop is recorded.
  const renderedSize = (): number => {
    const probe = assemble()
    // Worst-case digit width for `usedBytes` so the rebalance cannot undercount
    // the header it is about to render.
    probe.budget.usedBytes = budget.maxBytes
    return byteLength(renderAuditContext(probe))
  }
  const dropSnippet = (reasons: readonly ContextReason[]): boolean => {
    for (let index = snippets.length - 1; index >= 0; index -= 1) {
      const snippet = snippets[index]
      if (!snippet || !reasons.includes(snippet.reason)) continue
      snippets = snippets.filter((_, position) => position !== index)
      dropped.push(`snippet:${snippet.path}`)
      return true
    }
    return false
  }

  let guard = 0
  while (renderedSize() > budget.maxBytes && guard < 10_000) {
    guard += 1
    truncated = true
    // Lowest-priority material first; the changed zone is dropped last.
    if (dropSnippet(["config", "doc", "test", "type"])) continue
    if (definitions.length > 0) {
      definitions = definitions.slice(0, -1)
      continue
    }
    if (callChains.length > 0) {
      callChains = callChains.slice(0, -1)
      continue
    }
    if (dropSnippet(["hop"])) continue
    if (diffs.length > 0) {
      const lost = diffs[diffs.length - 1]
      diffs = diffs.slice(0, -1)
      dropped.push(lost ? `diff:${lost.path}` : "diff")
      continue
    }
    if (dropSnippet(["changed"])) continue
    break
  }

  // Converge `usedBytes` on the exact rendered size (the number is part of the
  // rendered header, so one pass can change the digit count).
  let bundle = assemble()
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const size = byteLength(renderAuditContext(bundle))
    if (size === usedBytes) break
    usedBytes = size
    bundle = assemble()
  }
  return bundle
}
