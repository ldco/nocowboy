/**
 * Trust-boundary adapter selection.
 *
 * The file extension decides which adapter reads the file. Everything else is
 * an explicit coverage entry: an unsupported language/framework is recorded,
 * never skipped. Adapters are pure functions of `(path, source)`, so the rule
 * is deterministic and testable without a running framework.
 */

import { PYTHON_EXTENSIONS, TYPESCRIPT_EXTENSIONS, extensionOf } from "./catalog"
import { analyzePython } from "./python"
import { analyzeTypescript } from "./typescript"
import { detectUnsupportedBoundaries } from "./unsupported"
import { mergeAnalysis, type BoundaryAnalysis, type BoundaryFile } from "./types"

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
