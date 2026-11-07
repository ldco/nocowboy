/**
 * Path classification and discovery for the asset scope.
 *
 * The matcher is the only place that decides which type a file belongs to; the
 * walk uses the same ignored-directory policy as the source walk so a worktree,
 * dependencies and fixtures cannot multiply the scope.
 */

import { readdirSync, statSync } from "node:fs"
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
  if (!base || GENERATED_ASSET.test(base)) return false
  if (assetTypeForPath(normalized)) return true
  return ASSET_CANDIDATE_EXTENSIONS.has(assetExtension(normalized)) || CSHARP_PROJECT.test(base)
}

function walkFiles(root: string, accept: (path: string) => boolean): string[] {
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
        if (!IGNORED_DIRS.has(name)) walk(full)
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
  return walkFiles(root, isAssetCandidatePath)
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
