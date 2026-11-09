/**
 * Manifest parsing for stack detection.
 *
 * A StackPack is detected from declared dependencies before it is detected from
 * config or a file convention: the dependency is the strongest signal and the
 * one that survives a renamed directory. This module reads the manifests the
 * audit accepts (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`,
 * `pom.xml`, `build.gradle(.kts)`, `composer.json`, `Gemfile`, `*.csproj`) into a
 * flat dependency set per package root. A manifest that cannot be parsed
 * contributes no dependencies — detection never invents one.
 *
 * Pure: parses the in-memory file set.
 */

import { baseName, normalizePath } from "../contract/domain/source"
import type { StackSource } from "./types"

export interface PackageManifest {
  /** Repository-relative path of the manifest. */
  path: string
  /** Package root: the manifest's directory, or "" at the repository root. */
  root: string
  /** Declared dependency or module names. */
  dependencies: ReadonlySet<string>
}

const PACKAGE_JSON_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const

/**
 * Whether a path is a build script the audit also reads as a dependency
 * manifest: Gradle declares a JVM project's dependencies in `build.gradle`, so
 * detection reads it — and a stack rule may still read it as source, because
 * release signing is configured there.
 */
export function isBuildScriptPath(path: string): boolean {
  const base = baseName(normalizePath(path))
  return base === "build.gradle" || base === "build.gradle.kts"
}

/** Whether a path is a manifest this module can read. */
export function isStackManifestPath(path: string): boolean {
  const base = baseName(normalizePath(path))
  if (base === "package.json" || base === "pyproject.toml" || base === "Cargo.toml") return true
  if (base === "go.mod" || base === "pom.xml" || base === "composer.json" || base === "Gemfile") return true
  if (isBuildScriptPath(path)) return true
  return base.toLowerCase().endsWith(".csproj")
}

/** Directory portion of a repository-relative path; "" at the root. */
export function packageRootOf(path: string): string {
  const normalized = normalizePath(path)
  const slash = normalized.lastIndexOf("/")
  return slash === -1 ? "" : normalized.slice(0, slash)
}

function jsonDependencies(source: string, fields: readonly string[]): Set<string> {
  const names = new Set<string>()
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    // Invalid JSON declares no dependency; detection never invents one.
    return names
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return names
  const record = parsed as Record<string, unknown>
  for (const field of fields) {
    const table = record[field]
    if (!table || typeof table !== "object" || Array.isArray(table)) continue
    for (const name of Object.keys(table)) names.add(name)
  }
  return names
}

/** Quoted dependency strings inside a TOML array or `key = "value"` table. */
function tomlArrayDependencies(source: string, header: RegExp): Set<string> {
  const names = new Set<string>()
  const block = header.exec(source)
  if (!block || block.index === undefined) return names
  const tail = source.slice(block.index)
  const array = /\[([\s\S]*?)\]/.exec(tail)
  const body = array?.[1]
  if (!body) return names
  // A PEP 508 requirement is `name[extras]op version`; the dependency name is
  // the leading token before any comparison operator.
  for (const match of body.matchAll(/["']([^"']+)["']/g)) {
    const spec = match[1]
    if (!spec) continue
    const name = spec.split(/[<>=!~;\s\[]/)[0]
    if (name) names.add(name)
  }
  return names
}

/** Keys of a TOML table such as `[tool.poetry.dependencies]` or `[dependencies]`. */
function tomlTableDependencies(source: string, header: string): Set<string> {
  const names = new Set<string>()
  const lines = source.split(/\r?\n/)
  let active = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      active = trimmed === `[${header}]`
      continue
    }
    if (!active || trimmed === "" || trimmed.startsWith("#")) continue
    const match = /^["']?([A-Za-z0-9_.-]+)["']?\s*=/.exec(trimmed)
    if (match?.[1]) names.add(match[1])
  }
  return names
}

function goModDependencies(source: string): Set<string> {
  const names = new Set<string>()
  for (const line of source.split(/\r?\n/)) {
    const match = /^\s*(?:require\s+)?([A-Za-z0-9_.~-]+\/[A-Za-z0-9_.~/-]+)\s+v\d/.exec(line)
    if (match?.[1]) names.add(match[1])
  }
  return names
}

function pomDependencies(source: string): Set<string> {
  const names = new Set<string>()
  for (const match of source.matchAll(/<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g)) {
    if (match[1]) names.add(match[1])
  }
  return names
}

function gemfileDependencies(source: string): Set<string> {
  const names = new Set<string>()
  for (const match of source.matchAll(/^\s*gem\s+["']([^"']+)["']/gm)) {
    if (match[1]) names.add(match[1])
  }
  return names
}

/**
 * A Gradle coordinate (`group:artifact:version`) is declared as a string
 * literal; the artifact is the name the catalogue keys on, exactly as with a
 * Maven `artifactId`. A plugin id has no colon and is kept whole.
 */
function gradleDependencies(source: string): Set<string> {
  const names = new Set<string>()
  const declaration =
    /\b(?:implementation|api|compileOnly|runtimeOnly|kapt|ksp|annotationProcessor|testImplementation|classpath)\s*\(?\s*["']([^"']+)["']/g
  for (const match of source.matchAll(declaration)) {
    const coordinate = match[1]
    if (!coordinate) continue
    const parts = coordinate.split(":")
    const name = parts.length >= 2 ? parts[1] : coordinate
    if (name) names.add(name)
  }
  return names
}

/**
 * `*.csproj` declares its framework two ways: a `PackageReference` /
 * `FrameworkReference` item, or the project SDK (`Microsoft.NET.Sdk.Web` for an
 * ASP.NET Core app). Both are declarations the audit can see, so both are read.
 */
function csprojDependencies(source: string): Set<string> {
  const names = new Set<string>()
  for (const match of source.matchAll(/<(?:PackageReference|FrameworkReference)\s+Include\s*=\s*["']([^"']+)["']/g)) {
    if (match[1]) names.add(match[1])
  }
  for (const match of source.matchAll(/<Project\b[^>]*\bSdk\s*=\s*["']([^"']+)["']/gi)) {
    if (match[1]) names.add(match[1])
  }
  return names
}

/** Dependencies one manifest declares, by basename. */
export function manifestDependencies(path: string, source: string): Set<string> {
  const base = baseName(normalizePath(path)).toLowerCase()
  if (base === "package.json") return jsonDependencies(source, PACKAGE_JSON_FIELDS)
  if (base === "composer.json") return jsonDependencies(source, ["require", "require-dev"])
  if (base === "pyproject.toml") {
    const names = tomlArrayDependencies(source, /^(?:\s*)dependencies\s*=/m)
    for (const name of tomlTableDependencies(source, "tool.poetry.dependencies")) names.add(name)
    return names
  }
  if (base === "cargo.toml") {
    const names = tomlTableDependencies(source, "dependencies")
    for (const name of tomlTableDependencies(source, "dev-dependencies")) names.add(name)
    return names
  }
  if (base === "go.mod") return goModDependencies(source)
  if (base === "pom.xml") return pomDependencies(source)
  if (base === "build.gradle" || base === "build.gradle.kts") return gradleDependencies(source)
  if (base === "gemfile") return gemfileDependencies(source)
  if (base.endsWith(".csproj")) return csprojDependencies(source)
  return new Set<string>()
}

/** Parse every manifest in the file set. */
export function readPackageManifests(files: readonly StackSource[]): PackageManifest[] {
  return files
    .filter((file) => isStackManifestPath(file.path))
    .map((file) => ({
      path: normalizePath(file.path),
      root: packageRootOf(file.path),
      dependencies: manifestDependencies(file.path, file.source),
    }))
}

/** Sorted, unique package roots (directories that hold a manifest). */
export function packageRoots(manifests: readonly PackageManifest[]): string[] {
  return [...new Set(manifests.map((manifest) => manifest.root))].sort()
}

/** True when `path` lives inside `root` ("" is the repository root). */
export function inPackage(root: string, path: string): boolean {
  if (root === "") return true
  return path === root || path.startsWith(`${root}/`)
}

/** Path relative to a package root. */
export function relativeToPackage(root: string, path: string): string {
  return root === "" ? path : path.slice(root.length + 1)
}
