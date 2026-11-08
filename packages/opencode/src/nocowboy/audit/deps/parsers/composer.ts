/**
 * `composer.lock` parser.
 *
 * Reads `packages` and `packages-dev` arrays: name, version, license, source
 * URL and dist shasum. A malformed file is unchecked.
 */

import type { Dependency, ParsedDependencies, SourceFile } from "../types"

type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function licenseOf(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined
  if (Array.isArray(value)) {
    const licenses = value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    return licenses.length > 0 ? licenses.join(" OR ") : undefined
  }
  return undefined
}

export function parseComposerLock(file: SourceFile): ParsedDependencies {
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
          format: "composer-lock",
          reason: "unparsable",
          detail: error instanceof Error ? error.message : String(error),
        },
      ],
    }
  }
  const root = object(data)
  if (!root) {
    return {
      dependencies: [],
      peers: [],
      unchecked: [{ path: file.path, format: "composer-lock", reason: "unparsable", detail: "top-level is not an object" }],
    }
  }
  const dependencies: Dependency[] = []
  const add = (value: unknown, scope: Dependency["scope"]): void => {
    if (!Array.isArray(value)) return
    for (const raw of value) {
      const entry = object(raw)
      if (!entry) continue
      const name = string(entry.name)
      const version = string(entry.version)
      if (!name || !version) continue
      const source = object(entry.source)
      const dist = object(entry.dist)
      const license = licenseOf(entry.license)
      dependencies.push({
        ecosystem: "composer",
        name,
        version,
        scope,
        path: file.path,
        line: 1,
        kind: "lockfile",
        direct: false,
        ...(license ? { license } : {}),
        ...(string(source?.url) ? { source: string(source?.url) } : {}),
        ...(string(dist?.shasum) ? { integrity: string(dist?.shasum) } : {}),
      })
    }
  }
  add(root.packages, "runtime")
  add(root["packages-dev"], "dev")
  return { dependencies, peers: [], unchecked: [] }
}
