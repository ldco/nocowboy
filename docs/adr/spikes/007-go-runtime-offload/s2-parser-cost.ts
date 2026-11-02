// S2 — indexing parser cost: per-call loader vs reused parser/query vs the
// construction term on its own. Evidence artifact for ADR-007; not product code.
//
// Run from the repository root:
//   bun run docs/adr/spikes/007-go-runtime-offload/s2-parser-cost.ts .
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(process.argv[2] ?? process.cwd())
const LIMIT = 200
const WARMUP_DROP = 10 // first files include one-time WASM grammar loads

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function listFiles(dir: string, limit: number): string[] {
  const files: string[] = []
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= limit) return
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) files.push(path)
    }
  }
  walk(dir)
  return files
}

const files = listFiles(join(ROOT, "packages/opencode/src"), LIMIT)
const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0)
const megabytes = bytes / 1024 / 1024

const entrypoint = await import(join(ROOT, "packages/nocowboy-indexing/src/tree-sitter/index.ts"))
const languageParser = await import(join(ROOT, "packages/nocowboy-indexing/src/tree-sitter/languageParser.ts"))

// A. per-call entrypoint: builds a Parser + Query for every file
await entrypoint.parseSourceCodeDefinitionsForFile(files[0]!)
const perCall: number[] = []
for (const file of files) {
  const started = performance.now()
  await entrypoint.parseSourceCodeDefinitionsForFile(file)
  perCall.push(performance.now() - started)
}
const perCallTotal = perCall.reduce((a, b) => a + b, 0)
const perCallSteady = perCall.slice(WARMUP_DROP)
console.log(
  `per-call entrypoint (parseSourceCodeDefinitionsForFile): ${files.length} files, ${megabytes.toFixed(2)} MiB, ` +
    `total=${perCallTotal.toFixed(0)}ms, median=${median(perCall).toFixed(2)}ms/file, ` +
    `${(megabytes / (perCallTotal / 1000)).toFixed(2)} MiB/s, steady-state n=${perCallSteady.length} median=${median(perCallSteady).toFixed(2)}ms/file`,
)

// B. construction term alone: loadRequiredLanguageParsers() with no parse
const construction: number[] = []
for (const file of files.slice(0, 50)) {
  const started = performance.now()
  await languageParser.loadRequiredLanguageParsers([file])
  construction.push(performance.now() - started)
}
console.log(
  `loadRequiredLanguageParsers per call (construction only, no parse): n=${construction.length} ` +
    `median=${median(construction).toFixed(2)}ms min=${Math.min(...construction).toFixed(2)}ms max=${Math.max(...construction).toFixed(2)}ms`,
)

// C. reused parser + query, same file list and order
const parsers = await languageParser.loadProjectLanguageParsers(join(ROOT, "packages/opencode/src"))
const ts = parsers["ts"]
if (!ts) throw new Error(`no ts parser loaded: ${Object.keys(parsers).join(", ")}`)
{
  const source = readFileSync(files[0]!, "utf8")
  ts.query.captures(ts.parser.parse(source)!.rootNode) // warmup
}
const reused: number[] = []
for (const file of files) {
  const source = readFileSync(file, "utf8")
  const started = performance.now()
  const tree = ts.parser.parse(source)!
  ts.query.captures(tree.rootNode)
  reused.push(performance.now() - started)
}
const reusedTotal = reused.reduce((a, b) => a + b, 0)
console.log(
  `reused parser + query (parse + captures): ${files.length} files, ${megabytes.toFixed(2)} MiB, ` +
    `total=${reusedTotal.toFixed(0)}ms, median=${median(reused).toFixed(2)}ms/file, ` +
    `${(megabytes / (reusedTotal / 1000)).toFixed(2)} MiB/s`,
)

// D. ratios, stated both ways so the doc cannot pick the flattering one silently
console.log(`ratio of medians (per-call / reused): ${(median(perCall) / median(reused)).toFixed(1)}x`)
console.log(`ratio of totals  (per-call / reused): ${(perCallTotal / reusedTotal).toFixed(1)}x`)
console.log(
  `construction share of per-call median: ${((median(construction) / median(perCall)) * 100).toFixed(0)}% ` +
    `(${median(construction).toFixed(2)}ms of ${median(perCall).toFixed(2)}ms)`,
)
