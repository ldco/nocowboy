/**
 * Manifest facts shared by profile detection.
 *
 * Detection must be honest: a profile is detected from a declared dependency,
 * a canonical config file or a source marker, and the evidence string names
 * which one. A project without any of them is `empty`, not `unchecked`.
 *
 * Pure: parses the in-memory file set.
 */

import { baseName, extensionOf, normalizePath, type SourceFile } from "../../contract/domain/source"

interface ProjectManifest {
  path: string
  name?: string
  /** `package.json#bin` present: the package ships an executable. */
  bin: boolean
  /** `package.json#exports` or `types` present: the package is consumable. */
  library: boolean
  /** Declared dependency names (runtime, dev, peer, optional). */
  dependencies: ReadonlySet<string>
  /** Declared versions, with workspace/npm ranges preserved as written. */
  versions: ReadonlyMap<string, string>
  /** `engines.node`, when the manifest declares one. */
  enginesNode?: string
}

const FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const

function readManifest(file: SourceFile): ProjectManifest | undefined {
  if (baseName(file.path) !== "package.json") return undefined
  try {
    const parsed = JSON.parse(file.source) as Record<string, unknown>
    const dependencies = new Set<string>()
    const versions = new Map<string, string>()
    for (const field of FIELDS) {
      const table = parsed[field]
      if (!table || typeof table !== "object" || Array.isArray(table)) continue
      for (const [name, version] of Object.entries(table)) {
        dependencies.add(name)
        if (typeof version === "string") versions.set(name, version)
      }
    }
    const enginesRaw = parsed.engines
    const engines =
      enginesRaw && typeof enginesRaw === "object" && !Array.isArray(enginesRaw)
        ? (enginesRaw as Record<string, unknown>)
        : undefined
    const enginesNode = typeof engines?.node === "string" ? engines.node : undefined
    return {
      path: normalizePath(file.path),
      ...(typeof parsed.name === "string" ? { name: parsed.name } : {}),
      bin: parsed.bin !== undefined,
      library: parsed.exports !== undefined || parsed.types !== undefined,
      dependencies,
      versions,
      ...(enginesNode !== undefined ? { enginesNode } : {}),
    }
  } catch {
    return undefined
  }
}

/** Every parseable `package.json` in the file set. */
export function readManifests(files: readonly SourceFile[]): ProjectManifest[] {
  const out: ProjectManifest[] = []
  for (const file of files) {
    const manifest = readManifest(file)
    if (manifest) out.push(manifest)
  }
  return out
}

/** The shallowest parseable manifest: the project's own, not a workspace child. */
export function rootManifest(files: readonly SourceFile[]): ProjectManifest | undefined {
  return [...readManifests(files)].sort(
    (left, right) =>
      left.path.split("/").length - right.path.split("/").length || left.path.localeCompare(right.path),
  )[0]
}

/** True when any manifest declares one of `names`. */
export function declaresAny(files: readonly SourceFile[], names: readonly string[]): string[] {
  const wanted = new Set(names)
  const found = new Set<string>()
  for (const manifest of readManifests(files)) {
    for (const dependency of manifest.dependencies) {
      if (wanted.has(dependency)) found.add(dependency)
    }
  }
  return [...found].sort()
}

/** Basenames under the file set, for config-file detection. */
export function hasFileNamed(files: readonly SourceFile[], names: readonly string[]): string[] {
  const wanted = new Set(names)
  return files.map((file) => baseName(file.path)).filter((name) => wanted.has(name))
}

/** True when any source file matches the pattern. */
export function sourceMatches(files: readonly SourceFile[], pattern: RegExp): string[] {
  return files
    .filter((file) => isTextSource(file.path) && pattern.test(file.source))
    .map((file) => normalizePath(file.path))
}

function isTextSource(path: string): boolean {
  return [
    "ts",
    "tsx",
    "js",
    "jsx",
    "mts",
    "cts",
    "mjs",
    "cjs",
    "py",
    "go",
    "rs",
    "rb",
    "php",
  ].includes(extensionOf(path))
}
