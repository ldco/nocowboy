/**
 * Incremental audit zones.
 *
 * A one-file change must not re-audit the whole repository. The knowledge graph
 * already knows which files import or call the changed file (callers) and which
 * files it imports or calls (callees); that one-hop neighbourhood is the
 * file's *zone*. Diff-mode targets exactly the changed files plus their zone,
 * never the untouched remainder:
 *
 *   changed a.ts  ->  { a.ts, its importers/callers, its imports/callees }
 *
 * The zone is also the unit of cache invalidation. `zoneGraphHash` hashes the
 * zone's file content hashes plus the relation edges induced by the zone, so a
 * change to any member invalidates the rest of its one-hop zone and nothing
 * else. The hash deliberately ignores `generatedAt` and edge insertion order:
 * two runs over the same tree must produce the same key.
 *
 * Pure: no filesystem, no engine.
 */

import { createHash } from "node:crypto"
import type { GraphEdge, GraphNode, GraphSnapshot } from "../knowledge-graph/provider"

export interface IndexedEdge {
  edge: GraphEdge
  /** File owning the `from` endpoint. */
  from: string
  /** File owning the `to` endpoint. */
  to: string
}

/**
 * A graph indexed by file. `contains` edges are file -> symbol declarations
 * derived from the file content; they add no caller/callee relation, so the
 * zone traverses only `import` and `call` edges.
 */
export interface GraphIndex {
  nodes: ReadonlyMap<string, GraphNode>
  /** file -> files it imports or calls. */
  outgoing: ReadonlyMap<string, ReadonlySet<string>>
  /** file -> files importing or calling it. */
  incoming: ReadonlyMap<string, ReadonlySet<string>>
  edges: readonly IndexedEdge[]
}

export interface DiffZone {
  /** The changed files that anchor this zone, sorted and unique. */
  changed: string[]
  /** Changed files plus every direct caller and callee, sorted and unique. */
  files: string[]
  /** Files that import or call a changed file. */
  callers: string[]
  /** Files a changed file imports or calls. */
  callees: string[]
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function fileOfNode(id: string, nodes: ReadonlyMap<string, GraphNode>): string {
  const node = nodes.get(id)
  if (node) return normalizePath(node.path)
  const hash = id.indexOf("#")
  return normalizePath(hash === -1 ? id : id.slice(0, hash))
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  if (!key || !value || key === value) return
  const set = map.get(key)
  if (set) set.add(value)
  else map.set(key, new Set([value]))
}

/** Build the file index once per run; zone queries are then O(zone). */
export function buildGraphIndex(snapshot: GraphSnapshot): GraphIndex {
  const nodes = new Map<string, GraphNode>()
  for (const node of snapshot.nodes) nodes.set(node.id, node)

  const outgoing = new Map<string, Set<string>>()
  const incoming = new Map<string, Set<string>>()
  const edges: IndexedEdge[] = []
  for (const edge of snapshot.edges) {
    if (edge.kind !== "import" && edge.kind !== "call") continue
    const from = fileOfNode(edge.from, nodes)
    const to = fileOfNode(edge.to, nodes)
    edges.push({ edge, from, to })
    addTo(outgoing, from, to)
    addTo(incoming, to, from)
  }

  edges.sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      a.edge.kind.localeCompare(b.edge.kind) ||
      a.edge.confidence.localeCompare(b.edge.confidence) ||
      a.edge.from.localeCompare(b.edge.from) ||
      a.edge.to.localeCompare(b.edge.to),
  )

  return { nodes, outgoing, incoming, edges }
}

/** The changed files plus their one-hop callers and callees. */
export function diffZone(changed: readonly string[], index: GraphIndex): DiffZone {
  const anchors = [...new Set(changed.map(normalizePath).filter(Boolean))].sort()
  const files = new Set(anchors)
  const callers = new Set<string>()
  const callees = new Set<string>()

  for (const anchor of anchors) {
    for (const caller of index.incoming.get(anchor) ?? []) {
      callers.add(caller)
      files.add(caller)
    }
    for (const callee of index.outgoing.get(anchor) ?? []) {
      callees.add(callee)
      files.add(callee)
    }
  }

  return {
    changed: anchors,
    files: [...files].sort(),
    callers: [...callers].sort(),
    callees: [...callees].sort(),
  }
}

/**
 * Diff-mode target list. `available` narrows the zone to the paths the run can
 * actually audit (production scope), so a graph neighbour outside scope is not
 * silently counted as checked.
 */
export function incrementalTargets(
  changed: readonly string[],
  index: GraphIndex,
  available?: ReadonlySet<string>,
): string[] {
  const zone = diffZone(changed, index)
  const files = available ? zone.files.filter((file) => available.has(file)) : zone.files
  return [...new Set(files)].sort()
}

/** Direct callers and callees of a file, sorted and unique. */
export function graphNeighbors(file: string, index: GraphIndex): string[] {
  const normalized = normalizePath(file)
  const files = new Set<string>()
  for (const caller of index.incoming.get(normalized) ?? []) files.add(caller)
  for (const callee of index.outgoing.get(normalized) ?? []) files.add(callee)
  files.delete(normalized)
  return [...files].sort()
}

/** The zone members for one file (itself plus direct callers and callees). */
function zoneFiles(file: string, index: GraphIndex): string[] {
  const normalized = normalizePath(file)
  return [normalized, ...graphNeighbors(normalized, index)].sort()
}

/**
 * Stable hash of one file's zone: member path -> content hash pairs plus the
 * relation edges both endpoints of which are in the zone. `generatedAt` and
 * edge order do not participate, so an unchanged tree always hashes the same.
 */
export function zoneGraphHash(
  file: string,
  index: GraphIndex,
  fileHash: (path: string) => string,
): string {
  const zone = zoneFiles(file, index)
  const members = new Set(zone)
  const content = zone.map((path) => [path, fileHash(path)] as const)
  const edges = index.edges
    .filter((edge) => members.has(edge.from) && members.has(edge.to))
    .map((edge) => [edge.from, edge.to, edge.edge.kind, edge.edge.confidence] as const)
  const payload = JSON.stringify({ members: content, edges })
  return createHash("sha256").update(payload).digest("hex")
}

/** SHA-256 of file content; the `fileHash` part of the cache key. */
export function hashFileContent(source: string): string {
  return createHash("sha256").update(source).digest("hex")
}
