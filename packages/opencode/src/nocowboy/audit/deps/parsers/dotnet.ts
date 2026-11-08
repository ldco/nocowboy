/**
 * NuGet parsers: `packages.lock.json` and `*.csproj`.
 *
 * The lockfile is the authoritative resolved graph; a project file is a
 * manifest. A missing version is not silently assumed — the file is reported
 * as unchecked so a central-package-management setup is visible.
 */

import { xmlAttributes, xmlChild } from "./common"
import type { Dependency, ParsedDependencies, SourceFile, UncheckedDependencyInput } from "../types"

type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined
}

export function parsePackagesLock(file: SourceFile): ParsedDependencies {
  let data: unknown
  try {
    data = JSON.parse(file.content)
  } catch (error) {
    return {
      dependencies: [],
      peers: [],
      unchecked: [
        {
          path: file.path,
          format: "nuget-lock",
          reason: "unparsable",
          detail: error instanceof Error ? error.message : String(error),
        },
      ],
    }
  }
  const root = object(data)
  const frameworks = object(root?.dependencies)
  if (!root || !frameworks) {
    return {
      dependencies: [],
      peers: [],
      unchecked: [{ path: file.path, format: "nuget-lock", reason: "unsupported-lockfile", detail: 'no "dependencies" object' }],
    }
  }
  const dependencies: Dependency[] = []
  for (const framework of Object.values(frameworks)) {
    const packages = object(framework)
    if (!packages) continue
    for (const [name, raw] of Object.entries(packages)) {
      const entry = object(raw)
      if (!entry) continue
      const version = typeof entry.resolved === "string" ? entry.resolved : undefined
      if (!version) continue
      const type = typeof entry.type === "string" ? entry.type : "Transitive"
      dependencies.push({
        ecosystem: "nuget",
        name,
        version,
        scope: type === "Direct" ? "runtime" : "unknown",
        path: file.path,
        line: 1,
        kind: "lockfile",
        direct: type === "Direct",
        ...(typeof entry.contentHash === "string" ? { integrity: entry.contentHash } : {}),
      })
    }
  }
  return { dependencies, peers: [], unchecked: [] }
}

export function parseCsproj(file: SourceFile): ParsedDependencies {
  const dependencies: Dependency[] = []
  const uncheckedEntries: UncheckedDependencyInput[] = []
  const pattern = /<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/gi
  let match = pattern.exec(file.content)
  while (match) {
    const attrs = xmlAttributes(match[1])
    const name = attrs.Include ?? attrs.Update
    const body = match[2] ?? ""
    const version = attrs.Version ?? xmlChild(body, "Version")
    if (!name) {
      match = pattern.exec(file.content)
      continue
    }
    if (!version || /\$\(/.test(version)) {
      uncheckedEntries.push({
        path: file.path,
        format: "nuget-project",
        reason: "unresolved-version",
        detail: name,
      })
      match = pattern.exec(file.content)
      continue
    }
    dependencies.push({
      ecosystem: "nuget",
      name,
      version,
      scope: /^\s*true\s*$/i.test(xmlChild(body, "PrivateAssets") ?? "") ? "dev" : "runtime",
      path: file.path,
      line: 1,
      kind: "manifest",
      direct: true,
    })
    match = pattern.exec(file.content)
  }
  return { dependencies, peers: [], unchecked: uncheckedEntries }
}
