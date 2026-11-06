/**
 * Trust-boundary adapter selection.
 *
 * The file extension decides which adapter reads the file. Everything else is
 * an explicit coverage entry: an unsupported language/framework is recorded,
 * never skipped. Adapters are pure functions of `(path, source)`, so the rule
 * is deterministic and testable without a running framework.
 */

import { analyzePython } from "./python"
import { analyzeTypescript } from "./typescript"
import { detectUnsupportedBoundaries } from "./unsupported"
import { mergeAnalysis, type BoundaryAnalysis, type BoundaryFile } from "./types"

const TYPESCRIPT_EXTENSIONS = new Set(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])
const PYTHON_EXTENSIONS = new Set(["py", "pyi"])

function extensionOf(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

/** Analyze one file with the adapter that owns its extension. */
export function analyzeBoundaryFile(file: BoundaryFile): BoundaryAnalysis {
  const extension = extensionOf(file.path)
  if (TYPESCRIPT_EXTENSIONS.has(extension)) {
    const analysis = analyzeTypescript(file)
    return mergeAnalysis([analysis, { sites: [], schemas: [], validations: [], unsupported: detectUnsupportedBoundaries(file) }])
  }
  if (PYTHON_EXTENSIONS.has(extension)) {
    return analyzePython(file)
  }
  return { sites: [], schemas: [], validations: [], unsupported: detectUnsupportedBoundaries(file) }
}

export function analyzeBoundaryFiles(files: readonly BoundaryFile[]): BoundaryAnalysis {
  return mergeAnalysis(files.map(analyzeBoundaryFile))
}
