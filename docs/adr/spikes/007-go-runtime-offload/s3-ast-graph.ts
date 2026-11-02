// S3 — end-to-end buildAstGraph on one package, using product code read-only.
// Evidence artifact for ADR-007; not product code.
//
// Run from the repository root:
//   bun run docs/adr/spikes/007-go-runtime-offload/s3-ast-graph.ts .
import { readdirSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(process.argv[2] ?? process.cwd())
const TARGET = join(ROOT, "packages/nocowboy-indexing/src")

function countSourceFiles(dir: string): number {
  let count = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) count += countSourceFiles(join(dir, entry.name))
    else if (/\.(ts|tsx)$/.test(entry.name)) count++
  }
  return count
}

const graph = await import(join(ROOT, "packages/opencode/src/nocowboy/knowledge-graph/ast.ts"))
const files = countSourceFiles(TARGET)
const started = performance.now()
const snapshot = await graph.buildAstGraph(TARGET)
const elapsed = performance.now() - started
console.log(
  `buildAstGraph: ${files} files, ${snapshot.nodes.length} nodes, ${snapshot.edges.length} edges, ` +
    `total=${elapsed.toFixed(0)}ms, ${(elapsed / files).toFixed(1)}ms/file`,
)
