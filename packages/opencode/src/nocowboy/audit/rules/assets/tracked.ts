/**
 * The tracked file set: the deterministic universe for path existence.
 *
 * `existsSync` is wrong for audit findings because it also sees gitignored
 * runtime artifacts (`.nocowboy/audit/seen.json`, generated caches). A file
 * appearing between two runs would silently turn a finding into "fixed". The
 * audit resolves paths against `git ls-files` instead: untracked and ignored
 * files never satisfy a reference, so the baseline is reproducible from a
 * clean checkout.
 */

import { relative } from "node:path"
import { normalizeAssetPath } from "./paths"

export interface TrackedTree {
  files: ReadonlySet<string>
  directories: ReadonlySet<string>
}

/** `undefined` outside a git work tree (tests on temp directories use `existsSync`). */
export function readTrackedTree(root: string): TrackedTree | undefined {
  const result = Bun.spawnSync(["git", "-C", root, "ls-files", "-z"], { killSignal: "SIGKILL", timeout: 60_000,
    stdout: "pipe",
    stderr: "ignore",
  })
  if (result.exitCode !== 0 || !result.stdout) return undefined
  const files = new Set<string>()
  const directories = new Set<string>()
  for (const raw of result.stdout.toString("utf-8").split("\u0000")) {
    if (raw === "") continue
    const path = normalizeAssetPath(raw)
    files.add(path)
    const segments = path.split("/")
    segments.pop()
    let prefix = ""
    for (const segment of segments) {
      prefix = prefix === "" ? segment : `${prefix}/${segment}`
      directories.add(prefix)
    }
  }
  return { files, directories }
}

/** True when a repo-relative path names a tracked file or directory. */
export function hasTrackedPath(tree: TrackedTree, path: string): boolean {
  const clean = normalizeAssetPath(path).replace(/\/+$/, "")
  if (clean === "" || clean.startsWith("../")) return false
  return tree.files.has(clean) || tree.directories.has(clean)
}

/** Repo-relative path of `absolute` under `root`, or `undefined` outside the tree. */
export function repoRelative(root: string, absolute: string): string | undefined {
  const rel = relative(root, absolute).replace(/\\/g, "/")
  return rel === "" || rel.startsWith("../") ? undefined : rel
}
