/**
 * Maven (`pom.xml`) and Gradle (`gradle.lockfile`) parsers.
 *
 * Maven dependency blocks with a `${property}` version cannot be resolved from
 * the POM alone; they are reported as unchecked. Gradle's lockfile lines are
 * `group:artifact:version=configuration,…`.
 */

import { xmlChild } from "./common"
import type { Dependency, ParsedDependencies, SourceFile, UncheckedDependencyInput } from "../types"

export function parsePomXml(file: SourceFile): ParsedDependencies {
  const dependencies: Dependency[] = []
  const uncheckedEntries: UncheckedDependencyInput[] = []
  const pattern = /<dependency>([\s\S]*?)<\/dependency>/gi
  let match = pattern.exec(file.content)
  while (match) {
    const body = match[1]
    const group = xmlChild(body, "groupId")
    const artifact = xmlChild(body, "artifactId")
    const version = xmlChild(body, "version")
    const scope = xmlChild(body, "scope") ?? "compile"
    const optional = xmlChild(body, "optional")
    if (!group || !artifact) {
      match = pattern.exec(file.content)
      continue
    }
    const name = `${group}:${artifact}`
    if (!version || /\$\{/.test(version)) {
      uncheckedEntries.push({
        path: file.path,
        format: "maven-pom",
        reason: "unresolved-version",
        detail: name,
      })
      match = pattern.exec(file.content)
      continue
    }
    const dependencyScope: Dependency["scope"] =
      scope === "test" ? "dev" : optional === "true" ? "optional" : "runtime"
    dependencies.push({
      ecosystem: "maven",
      name,
      version,
      scope: dependencyScope,
      path: file.path,
      line: 1,
      kind: "manifest",
      direct: true,
    })
    match = pattern.exec(file.content)
  }
  return { dependencies, peers: [], unchecked: uncheckedEntries }
}

export function parseGradleLockfile(file: SourceFile): ParsedDependencies {
  const dependencies: Dependency[] = []
  const uncheckedEntries: UncheckedDependencyInput[] = []
  const lines = file.content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (line === "" || line.startsWith("#")) continue
    const pair = /^([^=\s]+)=(.+)$/.exec(line)
    if (!pair) {
      uncheckedEntries.push({
        path: file.path,
        format: "gradle-lockfile",
        reason: "unparsable-spec",
        detail: `line ${index + 1}: ${line}`,
      })
      continue
    }
    const identity = pair[1]
    const parts = identity.split(":")
    if (parts.length < 3) {
      uncheckedEntries.push({
        path: file.path,
        format: "gradle-lockfile",
        reason: "unparsable-spec",
        detail: `line ${index + 1}: ${identity}`,
      })
      continue
    }
    const version = parts[parts.length - 1]
    const name = parts.slice(0, -1).join(":")
    dependencies.push({
      ecosystem: "gradle",
      name,
      version,
      scope: "runtime",
      path: file.path,
      line: index + 1,
      kind: "lockfile",
      direct: false,
    })
  }
  return { dependencies, peers: [], unchecked: uncheckedEntries }
}
