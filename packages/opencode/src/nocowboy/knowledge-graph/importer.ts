/**
 * Lightweight import-graph builder — fills the GraphProvider without an AST.
 *
 * `diff-impact-analysis` needs reverse import edges, not semantic analysis.
 * This scanner reads source files, extracts their `import`/`export … from`
 * specifiers, resolves the *relative* ones to files in the tree, and records one
 * `import` edge per resolved target (importer -> imported). Bare/package
 * specifiers are external and dropped. The graph is deliberately conservative:
 * a specifier that resolves to more than one candidate is marked `heuristic`
 * rather than guessed as `exact`. A specifier that resolves to the importer
 * itself is recorded as a self edge; the graph audit classifies it as
 * `graph/self-reexport` coverage, not as an inter-module cycle.
 *
 * Pure with respect to the provider: it only reads files.
 */

import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import type { GraphEdge, GraphNode, GraphSnapshot } from "./provider"
import { maskSource } from "./mask"

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", ".turbo", "coverage"])
const SPECIFIER = /\b(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g

function toPosix(value: string): string {
  return value.replaceAll("\\", "/")
}

/** Recursively list source files under `root`, repo-relative and posix. */
export function listSourceFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (!IGNORED_DIRS.has(name)) walk(full)
      } else if (stat.isFile() && SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext))) {
        out.push(toPosix(relative(root, full)))
      }
    }
  }
  walk(root)
  return out.sort()
}

function extractSpecifiers(source: string): string[] {
  const specs: string[] = []
  // Text inside a message ("`export * as X from "."`") is not an import: mask
  // every literal except the specifier position before matching.
  const code = maskSource(source, false)
  for (const match of code.matchAll(SPECIFIER)) {
    const spec = match[1] ?? match[2]
    if (spec) specs.push(spec)
  }
  return specs
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/")
  return index === -1 ? "" : path.slice(0, index)
}

export function joinImportPath(base: string, spec: string): string {
  const segments = (base ? base.split("/") : []).concat(spec.split("/"))
  const stack: string[] = []
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") stack.pop()
    else stack.push(segment)
  }
  return stack.join("/")
}

/**
 * ESM-style specifiers name the emitted file, not the source file. A consumer
 * writes `./x.js` while the repository stores `x.ts`; resolving only the literal
 * specifier loses every such edge (and every symbol imported through it).
 * Preference is source first: `.js` -> `.ts`, `.tsx`, `.js`; `.jsx` -> `.tsx`,
 * `.jsx`; `.mjs` -> `.mts`, `.ts`, `.mjs`; `.cjs` -> `.cts`, `.ts`, `.cjs`.
 */
const ESM_SOURCE_REPLACEMENTS: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".js"],
  ".jsx": [".tsx", ".jsx"],
  ".mjs": [".mts", ".ts", ".mjs"],
  ".cjs": [".cts", ".ts", ".cjs"],
}

function pushCandidate(target: string[], file: string, files: ReadonlySet<string>): void {
  if (!files.has(file) || target.includes(file)) return
  target.push(file)
}

/**
 * Resolve a root-relative or repo-relative path base to the files it can mean:
 * the exact path, an extension-appended file, or an `index` file. Returns every
 * candidate in preference order; `exact` only when there is exactly one.
 *
 * Both extensionless specifiers (`./x`) and ESM specifiers (`./x.js`,
 * `./x/index.js`) are supported. The order is deterministic: for an ESM
 * specifier the TypeScript/source counterpart comes before the literal emitted
 * file, so an ambiguous tree is reported as heuristic instead of silently
 * binding to a stale artifact.
 */
export function resolveFileCandidates(base: string, files: ReadonlySet<string>): string[] {
  const candidates: string[] = []
  const esm = Object.keys(ESM_SOURCE_REPLACEMENTS).find((extension) => base.endsWith(extension))
  if (esm) {
    const stem = base.slice(0, -esm.length)
    for (const extension of ESM_SOURCE_REPLACEMENTS[esm] ?? []) {
      pushCandidate(candidates, `${stem}${extension}`, files)
    }
    return candidates
  }

  pushCandidate(candidates, base, files)
  for (const extension of SOURCE_EXTENSIONS) pushCandidate(candidates, base + extension, files)
  for (const extension of SOURCE_EXTENSIONS) {
    pushCandidate(candidates, `${base}/index${extension}`, files)
  }
  return candidates
}

/**
 * Resolve a relative specifier against the file set. Returns every candidate:
 * `exact` only when there is exactly one, otherwise the caller marks `heuristic`.
 */
function resolveSpecifier(importer: string, spec: string, files: ReadonlySet<string>): string[] {
  if (!spec.startsWith(".")) return [] // bare/package import — external
  return resolveFileCandidates(joinImportPath(dirname(importer), spec), files)
}

/**
 * Build an import snapshot for a project root. `files` overrides discovery
 * (used by tests). Never throws: unreadable files are skipped.
 */
export function buildImportGraph(root: string, files?: readonly string[]): GraphSnapshot {
  const paths = (files ?? listSourceFiles(root)).map(toPosix)
  const fileSet = new Set(paths)
  const nodes: GraphNode[] = paths.map((path) => ({ id: path, kind: "file", path }))
  const edges: GraphEdge[] = []

  for (const path of paths) {
    let source: string
    try {
      source = readFileSync(join(root, path), "utf-8")
    } catch {
      continue
    }
    for (const spec of extractSpecifiers(source)) {
      const candidates = resolveSpecifier(path, spec, fileSet)
      if (candidates.length === 0) continue
      edges.push({
        from: path,
        to: candidates[0]!,
        kind: "import",
        // A specifier mapping to several files is not a proven relation.
        confidence: candidates.length === 1 ? "exact" : "heuristic",
      })
    }
  }

  return { nodes, edges, source: "memory", generatedAt: Date.now() }
}
