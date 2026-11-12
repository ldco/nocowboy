#!/usr/bin/env bun
/**
 * version-check.ts — release version consistency gate.
 *
 * A release is one version. The package, the newest finished-backlog folder,
 * the last described tag in docs/roadmap.json and the newest CHANGELOG section
 * must all name it. Without a machine gate a 1.20.5 package could ship with
 * 1.21.0 docs and only a human would notice (that is exactly what happened
 * before this script existed).
 *
 * Usage:
 *   bun scripts/version-check.ts --check   # gate (exit 1 on any mismatch)
 *
 * The check is read-only and has no third-party dependencies. It reuses the
 * roadmap reader and version ordering from scripts/lib/roadmap-types.ts instead
 * of duplicating them. The exported `checkVersionConsistency(root)` takes an
 * explicit root so tests can use throwaway fixture trees instead of mutating
 * the repository.
 *
 * `docs/CHANGELOG.md` is generated oldest→newest, so the newest release is the
 * highest semver section in the file, not the first heading. The gate selects
 * the maximum semver heading for that reason.
 *
 * Release authority: the last tag in docs/roadmap.json with a non-empty
 * description names the release being claimed. While a release is in progress
 * the roadmap audit has already archived the first finished features, so a
 * `docs/backlog/finished/<next>/` folder and a `## v<next>` CHANGELOG section
 * can exist before that release ships. Those artifacts are previews, not
 * release claims: any finished folder or CHANGELOG section NEWER than the
 * described release is ignored when comparing against the package. The gate
 * stays strict at or below the described release (a drift there still fails),
 * and a changelog with no section at/below the described release is still a
 * missing required source.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { loadRoadmapPair, parseVersionTag, sortVersions } from "./lib/roadmap-types"

const ROOT = join(import.meta.dir, "..")

/**
 * Version names understood by the shared roadmap parser (`parseVersionTag`):
 * x.y.z with an optional alpha/beta/rc suffix, with or without a leading `v`.
 * This is validation only — ordering and parsing stay in roadmap-types.
 */
const VERSION_NAME_RE = /^v?\d+\.\d+\.\d+(?:[-.]?(?:alpha|beta|rc))?$/i

/** Compare two version tags with the same ordering as generate-docs/roadmap sorting. */
function compareVersionTags(a: string, b: string): number {
  const va = parseVersionTag(a)
  const vb = parseVersionTag(b)
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const diff = (va[i] ?? 0) - (vb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Newest of `tags` using the same ordering as generate-docs/roadmap sorting.
 *
 * When `atMost` is given, tags newer than it are dropped first: they are
 * in-progress previews, not claims about `atMost` or any older release.
 */
export function newestVersionTag(tags: string[], atMost?: string | null): string | null {
  let valid = tags.map((tag) => tag.trim()).filter((tag) => VERSION_NAME_RE.test(tag))
  if (atMost != null) {
    const ceiling = normalizeVersion(atMost)
    valid = valid.filter((tag) => compareVersionTags(tag, ceiling) <= 0)
  }
  if (valid.length === 0) return null
  const sorted = sortVersions(valid.map((tag) => ({ tag })))
  return normalizeVersion(sorted[sorted.length - 1]!.tag)
}

/**
 * Statuses that are not plan work. A released feature carrying one of them is
 * archived history, not a defect.
 */
const NON_PLAN_STATUSES = new Set(["done", "abandoned", "removed", "cancelled"])

/**
 * Pending work cannot belong to a released version.
 *
 * A feature that is still `planned`/`in_progress`/`in_review`/`merged` under a
 * version that is already shipped is a plan error, and a silent one: the TUI
 * roadmap tab renders it as ordinary queued work of the next release, so the
 * only difference from real upcoming work is a tag nobody displays. It happened
 * on 2026-11-12: five imported items stayed `planned` under v1.27.0 after that
 * release was archived, and no gate noticed.
 *
 * The rule is one line: for every feature in the active plan whose status is
 * not terminal, `version` must be strictly newer than the release authority —
 * the last roadmap tag with a description, i.e. the release that has actually
 * been claimed as shipped. When no release has been claimed yet there is
 * nothing to violate.
 *
 * The authority, not the newest `docs/backlog/finished/` folder, is the
 * boundary on purpose. A finishing item archives itself into
 * `finished/<version>/` long before that release ships, so during a release
 * the newest folder names work that is still in flight. Comparing against it
 * would flag every remaining `planned` item of the release being assembled —
 * the exact false positive this boundary avoids.
 */
function checkActivePlanVersions(root: string): string[] {
  const authority = readRoadmapVersion(root).version
  if (authority === null) return []

  let pair
  try {
    pair = loadRoadmapPair(root)
  } catch {
    // A roadmap that cannot be read is reported by the roadmap source itself.
    return []
  }

  const errors: string[] = []
  for (const feature of pair.active.features ?? []) {
    const status = String(feature.status ?? "")
    if (NON_PLAN_STATUSES.has(status)) continue

    const id = typeof feature.id === "string" && feature.id.length > 0 ? feature.id : "(no id)"
    const version = String(feature.version ?? "").trim()
    if (!VERSION_NAME_RE.test(version)) {
      errors.push(
        `active feature ${id} has no release version; every pending feature must name the release it belongs to`,
      )
      continue
    }
    if (compareVersionTags(version, authority) <= 0) {
      errors.push(
        `active feature ${id} is ${status} in released v${normalizeVersion(version)}; retag it to the next release`,
      )
    }
  }
  return errors
}

/** Strip the optional `v` prefix; every source is compared in bare form. */
export function normalizeVersion(value: string): string {
  return value.trim().replace(/^v/, "")
}

export type VersionSourceName = "package" | "finished" | "roadmap" | "changelog"

export interface VersionSource {
  name: VersionSourceName
  /** Repository-relative path or directory that supplied the version. */
  label: string
  /** Normalized version, or null when the source has nothing to contribute. */
  version: string | null
}

export interface VersionMismatch {
  reference: string
  actual: string
  source: VersionSource
}

export interface VersionConsistencyResult {
  ok: boolean
  /** The package version every other source is compared against. */
  reference: string | null
  sources: VersionSource[]
  mismatches: VersionMismatch[]
  /** Missing or unreadable required sources. */
  errors: string[]
}

function readPackageVersion(root: string): { version: string | null; error?: string } {
  const path = join(root, "packages", "opencode", "package.json")
  if (!existsSync(path)) return { version: null, error: `missing ${path}` }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as { version?: unknown }
    if (typeof parsed.version !== "string" || parsed.version.trim() === "") {
      return { version: null, error: `${path} has no version string` }
    }
    return { version: normalizeVersion(parsed.version) }
  } catch (error) {
    return { version: null, error: `cannot read ${path}: ${(error as Error).message}` }
  }
}

/**
 * Newest semver-named directory under docs/backlog/finished/ that is not newer
 * than the described release (`atMost`). An absent, empty or only-newer
 * directory contributes no version: the source is optional.
 */
function readFinishedVersion(root: string, atMost?: string | null): { version: string | null; error?: string } {
  const dir = join(root, "docs", "backlog", "finished")
  if (!existsSync(dir)) return { version: null }
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    return { version: null, error: `cannot read ${dir}: ${(error as Error).message}` }
  }
  return {
    version: newestVersionTag(
      entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      atMost,
    ),
  }
}

/**
 * Last entry in docs/roadmap.json's versions array with non-empty prose.
 * A tag imported by tag only is not a release claim; it is skipped.
 */
function readRoadmapVersion(root: string): { version: string | null; error?: string } {
  let pair
  try {
    pair = loadRoadmapPair(root)
  } catch (error) {
    return { version: null, error: `cannot read roadmap: ${(error as Error).message}` }
  }
  let last: string | null = null
  for (const entry of pair.active.versions ?? []) {
    if (typeof entry.tag !== "string") continue
    if (typeof entry.description !== "string" || entry.description.trim() === "") continue
    if (!VERSION_NAME_RE.test(entry.tag)) continue
    last = normalizeVersion(entry.tag)
  }
  if (last === null) {
    return { version: null, error: `docs/roadmap.json has no version tag with a non-empty description` }
  }
  return { version: last }
}

/**
 * Highest semver `## vX.Y.Z` heading in docs/CHANGELOG.md that is not newer
 * than the described release (`atMost`). A changelog with sections but none
 * at/below `atMost` is a missing required source.
 */
function readChangelogVersion(root: string, atMost?: string | null): { version: string | null; error?: string } {
  const path = join(root, "docs", "CHANGELOG.md")
  if (!existsSync(path)) return { version: null, error: `missing ${path}` }
  let markdown: string
  try {
    markdown = readFileSync(path, "utf-8")
  } catch (error) {
    return { version: null, error: `cannot read ${path}: ${(error as Error).message}` }
  }
  const tags: string[] = []
  for (const line of markdown.split("\n")) {
    const match = line.match(/^##\s+(v\d+\.\d+\.\d+(?:[-.]?(?:alpha|beta|rc))?)\b/i)
    if (match) tags.push(match[1])
  }
  const newest = newestVersionTag(tags, atMost)
  if (newest === null) return { version: null, error: `${path} has no "## vX.Y.Z" release section` }
  return { version: newest }
}

/**
 * Read all four sources and compare them with the package version.
 *
 * `finished` is optional by design: a project with no finished release folders
 * (the first release) must not fail the gate. Every other source is required.
 */
export function checkVersionConsistency(root: string): VersionConsistencyResult {
  const errors: string[] = []
  const sources: VersionSource[] = []

  const pkg = readPackageVersion(root)
  sources.push({ name: "package", label: "packages/opencode/package.json", version: pkg.version })
  if (pkg.error) errors.push(pkg.error)

  // The described roadmap tag is the release authority. Read it first so the
  // archive and changelog can drop newer in-progress previews before the
  // comparison against the package version.
  const roadmap = readRoadmapVersion(root)
  const authority = roadmap.version

  const finished = readFinishedVersion(root, authority)
  sources.push({ name: "finished", label: "docs/backlog/finished/", version: finished.version })
  if (finished.error) errors.push(finished.error)

  sources.push({ name: "roadmap", label: "docs/roadmap.json", version: roadmap.version })
  if (roadmap.error) errors.push(roadmap.error)

  const changelog = readChangelogVersion(root, authority)
  sources.push({ name: "changelog", label: "docs/CHANGELOG.md", version: changelog.version })
  if (changelog.error) errors.push(changelog.error)

  const reference = pkg.version
  const mismatches: VersionMismatch[] = []
  if (reference !== null) {
    for (const source of sources) {
      if (source.name === "package" || source.version === null) continue
      if (source.version !== reference) {
        mismatches.push({ reference, actual: source.version, source })
      }
    }
  }

  errors.push(...checkActivePlanVersions(root))

  return {
    ok: errors.length === 0 && mismatches.length === 0,
    reference,
    sources,
    mismatches,
    errors,
  }
}

function main(): number {
  const result = checkVersionConsistency(ROOT)

  for (const error of result.errors) {
    console.error(`FAIL version-check: ${error}`)
  }
  for (const mismatch of result.mismatches) {
    console.error(`FAIL version ${mismatch.reference} != ${mismatch.actual} (${mismatch.source.label})`)
  }

  if (!result.ok) return 1

  console.log(`PASS version ${result.reference} (package, finished, roadmap, changelog)`)
  return 0
}

if (import.meta.main) process.exit(main())
