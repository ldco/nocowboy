/**
 * Parser dispatch for the dependency audit.
 *
 * `parseDependencyFile` is total: a recognized filename is parsed by its
 * ecosystem parser, an unrecognized filename is returned as `unchecked` with
 * `unsupported-format`. No input can crash the audit.
 */

import { parseBunLockfile, parseNpmLockfile, parseNpmManifest } from "./npm"
import { parseRequirementsTxt, parseUvLock } from "./python"
import { parseCargoLock, parseGoMod } from "./go"
import { parseComposerLock } from "./composer"
import { parseGemfileLock } from "./gem"
import { parseCsproj, parsePackagesLock } from "./dotnet"
import { parseGradleLockfile, parsePomXml } from "./java"
import { mergeParsed } from "../types"
import type { ParsedDependencies, SourceFile } from "../types"

function basename(path: string): string {
  return path.split("/").pop() ?? path
}

/** Filenames the dependency audit knows how to parse. */
export const DEPENDENCY_LOCKFILES: ReadonlySet<string> = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "bun.lock",
  "bun.lockb",
  "uv.lock",
  "go.mod",
  "Cargo.lock",
  "composer.lock",
  "Gemfile.lock",
  "packages.lock.json",
  "pom.xml",
  "gradle.lockfile",
])

/**
 * Lockfiles the dependency audit recognizes but does not parse. Their presence
 * is a coverage hole, not a clean result: discovery records each one as
 * unchecked so a Yarn/Pnpm/Poetry repository cannot look dependency-free.
 * Adding a parser means deleting the name from this map, and the map is the
 * explicit list of unsupported formats.
 */
export const UNSUPPORTED_LOCKFILES: Readonly<Record<string, string>> = {
  "yarn.lock": "yarn",
  "pnpm-lock.yaml": "pnpm",
  "Pipfile.lock": "pipenv",
  "poetry.lock": "poetry",
  "pdm.lock": "pdm",
  "conan.lock": "conan",
  "mix.lock": "hex",
  "Package.resolved": "swiftpm",
  "Podfile.lock": "cocoapods",
  "pubspec.lock": "pub",
  "packages.config": "nuget-packages-config",
  "deno.lock": "deno",
  "flake.lock": "nix",
  "shrinkwrap.yaml": "pnpm",
}

export function unsupportedLockfileFormat(path: string): string | undefined {
  return UNSUPPORTED_LOCKFILES[basename(path)]
}

const REQUIREMENTS = /^requirements(?:[-.][^/]*)?\.txt$/i

export function isRequirementsFile(path: string): boolean {
  return REQUIREMENTS.test(basename(path))
}

export function isCsproj(path: string): boolean {
  return /\.csproj$/i.test(path)
}

/** True when the path names a file the dependency parser set claims. */
export function isDependencyFile(path: string): boolean {
  return DEPENDENCY_LOCKFILES.has(basename(path)) || isRequirementsFile(path) || isCsproj(path)
}

export function isDockerfile(path: string): boolean {
  const base = basename(path)
  return base === "Dockerfile" || base.startsWith("Dockerfile.") || base.endsWith(".dockerfile") || base.endsWith(".Dockerfile")
}

export function isWorkflowFile(path: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path)
}

export function parseDependencyFile(file: SourceFile): ParsedDependencies {
  const base = basename(file.path)
  if (base === "package.json") return parseNpmManifest(file)
  if (base === "package-lock.json" || base === "npm-shrinkwrap.json") return parseNpmLockfile(file)
  if (base === "bun.lock" || base === "bun.lockb") return parseBunLockfile(file)
  if (isRequirementsFile(file.path)) return parseRequirementsTxt(file)
  if (base === "uv.lock") return parseUvLock(file)
  if (base === "go.mod") return parseGoMod(file)
  if (base === "Cargo.lock") return parseCargoLock(file)
  if (base === "composer.lock") return parseComposerLock(file)
  if (base === "Gemfile.lock") return parseGemfileLock(file)
  if (base === "packages.lock.json") return parsePackagesLock(file)
  if (isCsproj(file.path)) return parseCsproj(file)
  if (base === "pom.xml") return parsePomXml(file)
  if (base === "gradle.lockfile") return parseGradleLockfile(file)
  return {
    dependencies: [],
    peers: [],
    unchecked: [
      {
        path: file.path,
        format: "unknown",
        reason: "unsupported-format",
        detail: `no parser for ${base}`,
      },
    ],
  }
}

export function parseDependencyFiles(files: readonly SourceFile[]): ParsedDependencies {
  return mergeParsed(files.map(parseDependencyFile))
}
