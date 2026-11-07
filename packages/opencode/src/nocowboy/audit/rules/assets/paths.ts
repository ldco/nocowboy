/**
 * Path classification and discovery for the asset scope.
 *
 * The matcher is the only place that decides which type a file belongs to; the
 * walk uses the same ignored-directory policy as the source walk so a worktree,
 * dependencies and fixtures cannot multiply the scope.
 */

import { existsSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { IGNORED_DIRS } from "../../capability"
import { ASSET_CANDIDATE_EXTENSIONS, ASSET_TYPES } from "./catalog"
import type { AssetTypeSpec } from "./types"

const GENERATED_ASSET = /\.(?:min|gen|generated)\.[^.]+$/i
const CSHARP_PROJECT = /\.csproj$/i

export function normalizeAssetPath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

export function assetExtension(path: string): string {
  const base = normalizeAssetPath(path).split("/").pop() ?? ""
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

function basename(path: string): string {
  return path.split("/").pop() ?? ""
}

function matches(spec: AssetTypeSpec["match"], path: string): boolean {
  const normalized = normalizeAssetPath(path)
  const base = basename(normalized).toLowerCase()
  const extension = assetExtension(normalized)
  const segments = normalized.split("/").slice(0, -1).map((segment) => segment.toLowerCase())

  if (spec.extensions && !spec.extensions.includes(extension)) return false
  if (spec.pathPrefixes && !spec.pathPrefixes.some((prefix) => normalized.startsWith(prefix))) return false

  // Basename forms and directory segments are alternatives: a Dockerfile is
  // named `Dockerfile` OR `Dockerfile.prod` OR `app.dockerfile`, and an nginx
  // config is named `nginx.conf` OR lives under an `nginx/` directory.
  const named =
    (spec.basenames?.includes(base) ?? false) ||
    (spec.basenamePrefixes?.some((prefix) => base.startsWith(prefix)) ?? false) ||
    (spec.basenameSuffixes?.some((suffix) => base.endsWith(suffix)) ?? false) ||
    (spec.segments?.some((segment) => segments.includes(segment)) ?? false)
  if ((spec.basenames || spec.basenamePrefixes || spec.basenameSuffixes || spec.segments) && !named) return false
  return true
}

/** The asset type for a repository-relative path, or `undefined` for an unclaimed asset. */
export function assetTypeForPath(path: string): AssetTypeSpec | undefined {
  for (const entry of ASSET_TYPES) if (matches(entry.match, path)) return entry
  return undefined
}

/** True when the path belongs to the asset scope (typed or explicitly unchecked). */
export function isAssetCandidatePath(path: string): boolean {
  const normalized = normalizeAssetPath(path)
  const base = basename(normalized)
  if (!base) return false
  if (assetTypeForPath(normalized)) return true
  return ASSET_CANDIDATE_EXTENSIONS.has(assetExtension(normalized)) || CSHARP_PROJECT.test(base)
}

const FIXTURE_SEGMENTS: ReadonlySet<string> = new Set(["fixture", "fixtures", "__fixtures__"])

/**
 * Why a candidate asset is not inspected. These files are not dropped: the
 * scan records them as `unchecked` with this reason, so the report shows that
 * generated bundles, test fixtures and the human backlog staging area were
 * deliberately excluded from the detector pass.
 */
export type AssetExclusionReason = "generated" | "fixture" | "backlog"

export function isGeneratedAssetPath(path: string): boolean {
  return GENERATED_ASSET.test(basename(normalizeAssetPath(path)))
}

export function assetExclusionReason(path: string): AssetExclusionReason | undefined {
  const normalized = normalizeAssetPath(path)
  const segments = normalized.split("/").slice(0, -1)
  if (segments.some((segment) => FIXTURE_SEGMENTS.has(segment))) return "fixture"
  if (segments.includes("generated") || isGeneratedAssetPath(normalized)) return "generated"
  if (normalized.startsWith("docs/backlog/")) return "backlog"
  return undefined
}

/**
 * Workspace package roots (`packages/*`, nested `packages/<group>/<pkg>` with a
 * package.json). Documentation commonly writes package-relative references
 * (`src/…`, `test/…`); resolving them against the repository root alone is a
 * false-positive factory.
 */
export function workspacePackageRoots(root: string): string[] {
  const packagesDir = join(root, "packages")
  const roots: string[] = []
  let entries
  try {
    entries = readdirSync(packagesDir, { withFileTypes: true })
  } catch {
    return roots
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue
    const base = join(packagesDir, entry.name)
    if (existsSync(join(base, "package.json"))) roots.push(base)
    let nested
    try {
      nested = readdirSync(base, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of nested) {
      if (!child.isDirectory() || child.name === "node_modules" || child.name.startsWith(".")) continue
      const candidate = join(base, child.name)
      if (existsSync(join(candidate, "package.json"))) roots.push(candidate)
    }
  }
  return roots
}

/**
 * Directory traversal for the asset scope. Test fixtures and generated output
 * directories are entered so their files can be counted as `unchecked`;
 * dependency/build trees are still skipped.
 */
const ASSET_EXCLUDED_DIRS: ReadonlySet<string> = new Set(
  [...IGNORED_DIRS].filter((name) => name !== "fixture" && name !== "fixtures" && name !== "__fixtures__" && name !== "generated"),
)

function walkFiles(root: string, accept: (path: string) => boolean, ignored: ReadonlySet<string> = IGNORED_DIRS): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (!ignored.has(name)) walk(full)
        continue
      }
      if (!stat.isFile()) continue
      const rel = relative(root, full).replace(/\\/g, "/")
      if (accept(rel)) out.push(rel)
    }
  }
  walk(root)
  return out.sort()
}

/** Every asset file under `root`, repo-relative and posix. */
export function listAssetFiles(root: string): string[] {
  return walkFiles(root, isAssetCandidatePath, ASSET_EXCLUDED_DIRS)
}

/**
 * Plain-text files used by the CSS usage corpus (`script/colors.txt` and
 * friends). A token referenced by a build script is used, even though the file
 * is not itself an asset type.
 */
export function listTextFiles(root: string): string[] {
  return walkFiles(root, (path) => assetExtension(path) === "txt")
}


/** The type table rendered for docs and scope output. */
export function renderAssetTypeTable(types: readonly AssetTypeSpec[] = ASSET_TYPES): string {
  const rows = types.map((entry) => `${entry.id}\t${entry.language}\t${entry.detectors.join(", ")}`)
  return ["type\tlanguage\tdetectors", ...rows].join("\n")
}
