/**
 * pip / uv parsers.
 *
 * `requirements*.txt` is read line by line: comments, options, environment
 * markers, extras and `--hash` values are handled. `uv.lock` is TOML with one
 * `[[package]]` table per resolved package. Unparsable input is unchecked.
 */

import { parsePythonRequirement, parseTomlSections, tomlString } from "./common"
import type { Dependency, ParsedDependencies, SourceFile, UncheckedDependencyInput } from "../types"

function unchecked(file: SourceFile, format: string, reason: string, detail?: string): ParsedDependencies {
  const entry: UncheckedDependencyInput = { path: file.path, format, reason, ...(detail ? { detail } : {}) }
  return { dependencies: [], peers: [], unchecked: [entry] }
}

export function parseRequirementsTxt(file: SourceFile): ParsedDependencies {
  const dependencies: Dependency[] = []
  const uncheckedEntries: UncheckedDependencyInput[] = []
  const lines = file.content.split(/\r?\n/)
  let currentName: string | undefined
  let current: Dependency | undefined
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = raw.trim().replace(/\\$/, "").trim()
    if (line === "" || line.startsWith("#")) continue
    const hashes = [...line.matchAll(/--hash=([^\s]+)/g)].map((match) => match[1])
    if (line.startsWith("--hash=")) {
      const hash = line.slice("--hash=".length).trim()
      if (current) current.integrity = hash
      continue
    }
    if (line.startsWith("-")) continue
    const withoutHashes = line.replace(/\s*--hash=\S+/g, "").trim()
    const requirement = parsePythonRequirement(withoutHashes)
    if (!requirement) {
      uncheckedEntries.push({
        path: file.path,
        format: "pip-requirements",
        reason: "unparsable-requirement",
        detail: `line ${index + 1}: ${line}`,
      })
      continue
    }
    currentName = requirement.name
    if (!requirement.exact) {
      uncheckedEntries.push({
        path: file.path,
        format: "pip-requirements",
        reason: "unpinned-requirement",
        detail: `line ${index + 1}: ${currentName} ${requirement.constraint}`.trim(),
      })
      current = undefined
      continue
    }
    const dependency: Dependency = {
      ecosystem: "pip",
      name: requirement.name,
      version: requirement.exact,
      scope: "runtime",
      path: file.path,
      line: index + 1,
      kind: "lockfile",
      direct: true,
      ...(hashes.length > 0 ? { integrity: hashes.join(" ") } : {}),
    }
    current = dependency
    dependencies.push(dependency)
  }
  return { dependencies, peers: [], unchecked: uncheckedEntries }
}

export function parseUvLock(file: SourceFile): ParsedDependencies {
  const sections = parseTomlSections(file.content)
  const packages = sections.filter((section) => section.array && section.path.join("/") === "package")
  if (packages.length === 0) {
    return unchecked(file, "uv-lock", "unsupported-lockfile", 'no [[package]] tables')
  }
  const dependencies: Dependency[] = []
  for (const section of packages) {
    const name = tomlString(section.values.name)
    const version = tomlString(section.values.version)
    if (!name || !version) continue
    const source = section.values.source
    const registry =
      source && typeof source === "object" ? String((source as Record<string, unknown>).registry ?? "") : ""
    dependencies.push({
      ecosystem: "pip",
      name,
      version,
      scope: "runtime",
      path: file.path,
      line: section.line,
      kind: "lockfile",
      direct: false,
      ...(registry ? { source: registry } : {}),
    })
  }
  return { dependencies, peers: [], unchecked: [] }
}
