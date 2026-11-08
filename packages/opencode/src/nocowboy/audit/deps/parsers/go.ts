/**
 * `go.mod` parser.
 *
 * Reads `require` blocks and single-line requirements, keeps the `// indirect`
 * marker as the direct/transitive bit, and reports a malformed module line as
 * unchecked instead of dropping it silently.
 */

import { parseTomlSections, tomlString, stripHashComment } from "./common"
import type { Dependency, ParsedDependencies, SourceFile, UncheckedDependencyInput } from "../types"

interface GoRequirement {
  name: string
  version: string
  direct: boolean
  line: number
}

function parseRequireLine(text: string, line: number, direct: boolean): GoRequirement | undefined {
  const cleaned = stripHashComment(text).trim()
  if (cleaned === "") return undefined
  const parts = cleaned.split(/\s+/)
  if (parts.length < 2) return undefined
  const name = parts[0]
  const version = parts[1]
  if (!name || !version || !/^v\d/.test(version)) return undefined
  return { name, version, direct, line }
}

export function parseGoMod(file: SourceFile): ParsedDependencies {
  const dependencies: Dependency[] = []
  const uncheckedEntries: UncheckedDependencyInput[] = []
  const lines = file.content.split(/\r?\n/)
  let inRequire = false
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = stripHashComment(raw).trim()
    if (line === "") continue
    if (/^require\s*\(\s*$/.test(line)) {
      inRequire = true
      continue
    }
    if (inRequire && line === ")") {
      inRequire = false
      continue
    }
    if (inRequire) {
      const indirect = /\/\/\s*indirect\b/.test(raw)
      const requirement = parseRequireLine(raw.replace(/\/\/.*$/, ""), index + 1, !indirect)
      if (!requirement) {
        if (!/^\/\//.test(line)) {
          uncheckedEntries.push({
            path: file.path,
            format: "go-mod",
            reason: "unparsable-requirement",
            detail: `line ${index + 1}: ${line}`,
          })
        }
        continue
      }
      dependencies.push({
        ecosystem: "go",
        name: requirement.name,
        version: requirement.version,
        scope: "runtime",
        path: file.path,
        line: requirement.line,
        kind: "lockfile",
        direct: requirement.direct,
      })
      continue
    }
    const single = /^require\s+(.+)$/.exec(line)
    if (single) {
      const requirement = parseRequireLine(single[1], index + 1, true)
      if (requirement) {
        dependencies.push({
          ecosystem: "go",
          name: requirement.name,
          version: requirement.version,
          scope: "runtime",
          path: file.path,
          line: requirement.line,
          kind: "lockfile",
          direct: true,
        })
      } else {
        uncheckedEntries.push({
          path: file.path,
          format: "go-mod",
          reason: "unparsable-requirement",
          detail: `line ${index + 1}: ${line}`,
        })
      }
    }
  }
  return { dependencies, peers: [], unchecked: uncheckedEntries }
}

/** Cargo.lock: one `[[package]]` table per resolved crate. */
export function parseCargoLock(file: SourceFile): ParsedDependencies {
  const sections = parseTomlSections(file.content)
  const packages = sections.filter((section) => section.array && section.path.join("/") === "package")
  if (packages.length === 0) {
    return {
      dependencies: [],
      peers: [],
      unchecked: [
        { path: file.path, format: "cargo-lock", reason: "unsupported-lockfile", detail: "no [[package]] tables" },
      ],
    }
  }
  const dependencies: Dependency[] = []
  for (const section of packages) {
    const name = tomlString(section.values.name)
    const version = tomlString(section.values.version)
    if (!name || !version) continue
    const checksum = tomlString(section.values.checksum)
    const source = tomlString(section.values.source)
    dependencies.push({
      ecosystem: "cargo",
      name,
      version,
      scope: "runtime",
      path: file.path,
      line: section.line,
      kind: "lockfile",
      direct: false,
      ...(checksum ? { integrity: checksum } : {}),
      ...(source ? { source } : {}),
    })
  }
  return { dependencies, peers: [], unchecked: [] }
}
