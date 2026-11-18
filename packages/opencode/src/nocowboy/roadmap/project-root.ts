// Where the project root is, from any subdirectory of it.
//
// `docs/roadmap.json` is the anchor: a command run from `packages/opencode`
// must still find the roadmap at the repository root, because the root is the
// only place the backlog and the importer look.

import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** True when a roadmap.json exists at `dir` and declares at least one feature. */
export function hasFeatures(dir: string): boolean {
  try {
    const raw = readFileSync(join(dir, "docs", "roadmap.json"), "utf-8")
    const data = JSON.parse(raw) as { features?: unknown[] }
    return Array.isArray(data.features) && data.features.length > 0
  } catch {
    return false
  }
}

/**
 * The git worktree root of `cwd`, when there is one.
 *
 * `Bun.spawnSync` because the caller is a synchronous command; the timeout and
 * SIGKILL keep a stuck git from pinning the event loop (ADR-027). Outside a
 * repo git prints to stderr and exits non-zero — that is a normal answer here.
 */
function gitToplevel(cwd: string): string | undefined {
  const result = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
    timeout: 5000,
    killSignal: "SIGKILL",
  })
  if (result.exitCode !== 0) return
  const root = new TextDecoder().decode(result.stdout).trim()
  return root || undefined
}

/** Detect project root: prefer the roadmap that actually has features.
 *
 * A stale empty `docs/roadmap.json` template (e.g. left inside a package
 * directory) must never shadow the real roadmap — that silently turns the
 * whole verification step into a no-op. */
export function detectProjectRoot(cwd: string = process.cwd()): string {
  const gitRoot = gitToplevel(cwd)
  const ancestors = [cwd, gitRoot, dirname(cwd), dirname(dirname(cwd))].filter(
    (dir): dir is string => Boolean(dir),
  )
  const unique = [...new Set(ancestors)]
  // 1. The first candidate whose roadmap actually has features.
  for (const dir of unique) if (hasFeatures(dir)) return dir
  // 2. Otherwise the first candidate that has a roadmap at all.
  for (const dir of unique) if (existsSync(join(dir, "docs", "roadmap.json"))) return dir
  return unique[0] ?? cwd
}
