/**
 * `Gemfile.lock` parser.
 *
 * Reads `GEM/PATH/GIT specs` blocks (4-space indented `name (version)`) and the
 * `DEPENDENCIES` section, which marks direct dependencies. A spec line that
 * cannot be read is reported as unchecked.
 */

import type { Dependency, ParsedDependencies, SourceFile, UncheckedDependencyInput } from "../types"

const SPEC = /^\s{4}([A-Za-z0-9_.-]+)\s+\(([^)]+)\)\s*$/
const DIRECT = /^\s{2}([A-Za-z0-9_.-]+)(?:\s+\(([^)]+)\))?(!)?\s*$/

export function parseGemfileLock(file: SourceFile): ParsedDependencies {
  const dependencies: Dependency[] = []
  const uncheckedEntries: UncheckedDependencyInput[] = []
  const directVersions = new Map<string, string | undefined>()
  let section = ""
  let inDependencies = false
  const lines = file.content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (/^[A-Z][A-Z ]*$/.test(line.trim()) && line.trim() !== "") {
      section = line.trim()
      inDependencies = section === "DEPENDENCIES"
      continue
    }
    if (inDependencies) {
      const match = DIRECT.exec(line)
      if (match) directVersions.set(match[1], match[2])
      continue
    }
    if (section !== "GEM" && section !== "PATH" && section !== "GIT") continue
    if (/^\s{2}specs:\s*$/.test(line)) continue
    if (/^\s{2}[a-z]/.test(line)) continue
    const match = SPEC.exec(line)
    if (!match) {
      if (/^\s{4}\S/.test(line)) {
        uncheckedEntries.push({
          path: file.path,
          format: "gem-lock",
          reason: "unparsable-spec",
          detail: `line ${index + 1}: ${line.trim()}`,
        })
      }
      continue
    }
    dependencies.push({
      ecosystem: "gem",
      name: match[1],
      version: match[2],
      scope: "runtime",
      path: file.path,
      line: index + 1,
      kind: "lockfile",
      direct: false,
    })
  }
  for (const dependency of dependencies) {
    dependency.direct = directVersions.has(dependency.name)
  }
  return { dependencies, peers: [], unchecked: uncheckedEntries }
}
