/**
 * Project-level structure scanning: read files, parse structured ones, scan.
 *
 * Split from `structure-scan.ts` so the pure rule core stays small; the rules
 * and the reader share one code path for the diff lane and the full lane.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseDefinitionsForFile, parseTokensForFile, type AstDefinition, type AstToken } from "@nocowboy/indexing"
import { isStructuredPath, listAuditSourceFiles } from "../capability"
import { declaresGeneratedSource } from "../generated"
import type { StructureAuditResult, StructureFile, StructureScanOptions } from "./structure"
import { scanStructureFiles } from "./structure-scan"
/**
 * Read and scan an explicit set of repository-relative paths.
 *
 * The diff lane (pre-commit, CI) and the full lane share this function, so a
 * path list cannot change how a file is measured: same reader, same AST route,
 * same rules. Machine-generated sources are skipped: their size is not a defect
 * to refactor and would drown the metric that guards hand-written files.
 */
export async function scanStructurePaths(
  root: string,
  paths: readonly string[],
  options: StructureScanOptions = {},
): Promise<StructureAuditResult> {
  const started = performance.now()
  const files: StructureFile[] = []
  for (const path of paths) {
    let source: string
    try {
      source = readFileSync(join(root, path), "utf-8")
    } catch {
      continue
    }
    if (declaresGeneratedSource(source)) continue
    if (!isStructuredPath(path)) {
      files.push({ path, source })
      continue
    }
    const full = join(root, path)
    const tokens: readonly AstToken[] = await parseTokensForFile(full)
    const definitions: readonly AstDefinition[] = await parseDefinitionsForFile(full)
    files.push({ path, source, tokens, definitions })
  }
  const result = scanStructureFiles(files, options)
  return { ...result, root, stats: { ...result.stats, durationMs: performance.now() - started } }
}

/** Read the audit scope, parse structured files, and scan. Never mutates the tree. */
export async function scanStructureProject(
  root: string,
  options: StructureScanOptions = {},
): Promise<StructureAuditResult> {
  return scanStructurePaths(root, listAuditSourceFiles(root), options)
}
