/**
 * version-sync.ts — the documentation version gate.
 *
 * "Source of truth is the code": the release version lives in
 * `packages/opencode/package.json`. Any doc that *claims* the current version
 * must claim that same value. `docs/known-issues.md` is such a doc — it opens
 * with "Текущая версия: **x.y.z**".
 *
 * Without a machine check the claim silently rots (it already did: the file
 * described 1.3.1 and then a 0.11.0-alpha snapshot while the package had moved
 * on). `checkKnownIssuesVersion()` is called by `docs:check`
 * (`generate-docs.ts --check`) and is unit-tested in both directions.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const VERSION_RE = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/

/**
 * Extract the version that `docs/known-issues.md` claims for the engine.
 * Accepts the Russian and English spellings of the line; returns `null` when
 * the file states no parseable version.
 */
export function extractClaimedVersion(markdown: string): string | null {
  const line = markdown
    .split("\n")
    .find((l) => /Текущая версия|Current version/i.test(l))
  if (!line) return null
  return line.match(VERSION_RE)?.[1] ?? null
}

export interface VersionCheckResult {
  claimed: string | null
  actual: string | null
  error: string | null
}

/**
 * Compare the version claimed in `docs/known-issues.md` with the real package
 * version. Pure filesystem read; `root` is overridable so tests can prove both
 * directions against throwaway trees instead of mutating the repository.
 */
export function checkKnownIssuesVersion(root: string): VersionCheckResult {
  const knownPath = join(root, "docs", "known-issues.md")
  const pkgPath = join(root, "packages", "opencode", "package.json")

  if (!existsSync(knownPath)) {
    return { claimed: null, actual: null, error: `version-sync: missing ${knownPath}` }
  }
  if (!existsSync(pkgPath)) {
    return { claimed: null, actual: null, error: `version-sync: missing ${pkgPath}` }
  }

  let actual: unknown
  try {
    actual = JSON.parse(readFileSync(pkgPath, "utf-8")).version
  } catch (error) {
    return {
      claimed: null,
      actual: null,
      error: `version-sync: cannot read ${pkgPath}: ${(error as Error).message}`,
    }
  }
  if (typeof actual !== "string" || actual.length === 0) {
    return { claimed: null, actual: null, error: `version-sync: ${pkgPath} has no version string` }
  }

  const claimed = extractClaimedVersion(readFileSync(knownPath, "utf-8"))
  if (claimed === null) {
    return {
      claimed,
      actual,
      error: `version-sync: docs/known-issues.md states no "Текущая версия" line (package is ${actual})`,
    }
  }
  if (claimed !== actual) {
    return {
      claimed,
      actual,
      error: `version-sync: docs/known-issues.md claims ${claimed} but packages/opencode/package.json is ${actual}`,
    }
  }
  return { claimed, actual, error: null }
}
