/**
 * Stack detection.
 *
 * Detection is per package root, not per repository: a monorepo holds several
 * stacks, each app with its own `package.json`. A stack is detected from its
 * declared dependency, its canonical config file, or a file convention — the
 * evidence records which one, so the report never claims a stack it did not
 * see. A detected framework with no pack is an `UnsupportedStack` entry and the
 * report renders it `unchecked`; it is never a silent clean.
 *
 * Package roots come from the manifests the audit accepts. A manifest that
 * cannot be parsed still defines a package root (its directory) but contributes
 * no dependencies.
 *
 * Pure: path list plus manifest sources in, detections out.
 */

import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { IGNORED_DIRS } from "../capability"
import { isAuditArtifactPath } from "../artifacts"
import { normalizePath } from "../contract/domain/source"
import { STACK_CATALOG, type StackCatalogEntry } from "./catalog"
import {
  inPackage,
  isStackManifestPath,
  packageRootOf,
  packageRoots,
  readPackageManifests,
  relativeToPackage,
  type PackageManifest,
} from "./manifest"
import type {
  DetectedStack,
  StackDetectionResult,
  StackSource,
  UnsupportedStack,
} from "./types"

export interface StackDetectionInput {
  /** Repository-relative paths; config files and conventions come from here. */
  paths: readonly string[]
  /** Manifest sources (package.json, pyproject.toml, go.mod, ...). */
  manifests: readonly StackSource[]
}

interface Signal {
  kind: "dependency" | "config" | "convention"
  detail: string
}

const CONVENTION_CACHE = new Map<string, RegExp>()

function convention(pattern: string): RegExp {
  const cached = CONVENTION_CACHE.get(pattern)
  if (cached) return cached
  const compiled = new RegExp(pattern)
  CONVENTION_CACHE.set(pattern, compiled)
  return compiled
}

/** Dependency names for one package root, from all its manifests. */
function dependenciesFor(root: string, manifests: readonly PackageManifest[]): Set<string> {
  const names = new Set<string>()
  for (const manifest of manifests) {
    if (manifest.root !== root) continue
    for (const name of manifest.dependencies) names.add(name)
  }
  return names
}

/** The most specific package root that contains `path`. */
function owningRoot(path: string, roots: readonly string[]): string {
  let owner = ""
  for (const candidate of roots) {
    if (inPackage(candidate, path) && candidate.length > owner.length) owner = candidate
  }
  return owner
}

function signalsFor(
  entry: StackCatalogEntry,
  root: string,
  roots: readonly string[],
  paths: readonly string[],
  manifests: readonly PackageManifest[],
): Signal[] {
  const signals: Signal[] = []
  const dependencies = dependenciesFor(root, manifests)

  for (const dependency of entry.detection.dependencies) {
    if (dependencies.has(dependency)) {
      const manifest = manifests.find((candidate) => candidate.root === root && candidate.dependencies.has(dependency))
      signals.push({
        kind: "dependency",
        detail: `${manifest?.path ?? "manifest"} declares ${dependency}`,
      })
    }
  }

  for (const path of paths) {
    if (!inPackage(root, path)) continue
    // A path belongs to the most specific package that contains it; a workspace
    // root must not claim a nested app's config file or `app/` convention. With
    // no manifest at all the repository root owns everything.
    if (roots.length > 0 && owningRoot(path, roots) !== root) continue
    const relative = relativeToPackage(root, normalizePath(path))
    if (entry.detection.configFiles.includes(relative)) {
      signals.push({ kind: "config", detail: `config file ${path}` })
      continue
    }
    for (const pattern of entry.detection.conventions) {
      if (convention(pattern).test(relative)) {
        signals.push({ kind: "convention", detail: `convention ${pattern} matched ${path}` })
        break
      }
    }
  }

  return signals
}

/**
 * Detect every stack the input proves, per package root. Catalogue entries are
 * returned in a stable order: package root, then priority (P0 first), then id.
 */
export function detectStacks(
  input: StackDetectionInput,
  catalog: readonly StackCatalogEntry[] = STACK_CATALOG,
): StackDetectionResult {
  const manifests = readPackageManifests(input.manifests)
  const roots = packageRoots(manifests)
  const paths = [...new Set(input.paths.map(normalizePath))].sort()

  const stacks: DetectedStack[] = []
  const unsupported: UnsupportedStack[] = []

  // The repository root is always a scan root: `mix.exs`, `tauri.conf.json` and
  // a path convention live there even when the only manifest is a nested one
  // (`assets/package.json`, a `src-tauri/Cargo.toml`). A path still belongs to
  // its most specific package root, so the root row never claims a nested app.
  const scanRoots = [...new Set(["", ...roots])].sort()

  for (const root of scanRoots) {
    for (const entry of catalog) {
      const signals = signalsFor(entry, root, roots, paths, manifests)
      if (signals.length === 0) continue
      const evidence = [...new Set(signals.map((signal) => signal.detail))].sort()
      if (entry.implemented) {
        stacks.push({
          id: entry.id,
          title: entry.title,
          language: entry.language,
          frameworks: entry.frameworks,
          priority: entry.priority,
          kind: entry.kind,
          packageRoot: root,
          evidence,
        })
        continue
      }
      // Only an application framework is an unchecked hole. A missing library
      // or runtime pack is a matrix row, not a claim that the artifact is clean.
      if (entry.kind !== "framework") continue
      unsupported.push({
        id: entry.id,
        title: entry.title,
        framework: entry.frameworks[0] ?? entry.title,
        packageRoot: root,
        priority: entry.priority,
        evidence,
        reason: "unsupported-stack",
      })
    }
  }

  const priorityOrder = { P0: 0, P1: 1, P2: 2 } as const
  stacks.sort(
    (left, right) =>
      left.packageRoot.localeCompare(right.packageRoot) ||
      priorityOrder[left.priority] - priorityOrder[right.priority] ||
      left.id.localeCompare(right.id),
  )
  unsupported.sort(
    (left, right) =>
      left.packageRoot.localeCompare(right.packageRoot) ||
      priorityOrder[left.priority] - priorityOrder[right.priority] ||
      left.id.localeCompare(right.id),
  )

  return { stacks, unsupported, packages: scanRoots.length }
}

/** Every manifest path a detection walk must read. */
export function stackManifestPaths(paths: readonly string[]): string[] {
  return [...new Set(paths.map(normalizePath).filter(isStackManifestPath))].sort()
}

/** The most specific package root a repository-relative path belongs to. */
export function owningPackageRoot(path: string, roots: readonly string[]): string {
  const normalized = normalizePath(path)
  const matches = roots.filter((root) => inPackage(root, normalized))
  return matches.sort((left, right) => right.length - left.length)[0] ?? packageRootOf(normalized)
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/")
}

/**
 * Every regular file under `root`, repository-relative and posix, skipping the
 * audit's ignored directories. The walk reads directory entries only; manifests
 * are read separately by `readStackDetectionInput`.
 */
export function listStackPaths(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      // An unreadable directory proves no path; the walk skips it.
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let stat
      try {
        stat = statSync(full)
      } catch {
        // A disappearing entry is not a detection signal.
        continue
      }
      if (stat.isDirectory()) {
        if (!IGNORED_DIRS.has(name)) walk(full)
      } else if (stat.isFile()) {
        const path = toPosix(relative(root, full))
        if (isAuditArtifactPath(root, path)) continue
        out.push(path)
      }
    }
  }
  walk(root)
  return out.sort()
}

/** Build the detection input from a repository root, reading only manifests. */
export function readStackDetectionInput(root: string, paths?: readonly string[]): StackDetectionInput {
  const all = [...(paths ?? listStackPaths(root))]
  const manifests: StackSource[] = []
  for (const path of stackManifestPaths(all)) {
    try {
      manifests.push({ path, source: readFileSync(join(root, path), "utf-8") })
    } catch {
      // A manifest that disappears between walk and read proves nothing.
    }
  }
  return { paths: all, manifests }
}
