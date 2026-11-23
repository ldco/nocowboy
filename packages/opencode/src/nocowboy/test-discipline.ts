//
// nocowboy_change — a full test-suite run is a milestone event, not a per-edit ritual.
//
// The isolated runner already knows the difference between a full run (no
// positional patterns) and a targeted one (`bun run test test/foo`). ADR-033: a
// full run on an unchanged, clean tree proves nothing new on the second attempt,
// so it is served from a proof keyed by the code tree instead of paying minutes
// again. The key is the same `codeTree` ADR-031 uses for verify proofs, so there
// is one definition of "this code" in the harness.
//
// Only an `ok` verdict is ever served. A failure, a timeout and a dirty working
// tree (an edit in progress) always re-run. CI and --force bypass the proof.
//
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { codeTree } from "@/nocowboy/roadmap/verify-proof-cache"

export const TEST_CACHE_DIR = path.join(".nocowboy", "cache", "test")
/**
 * Harness-owned runtime state. It is never source: a proof file written by this
 * module must not make its own tree "dirty" and invalidate itself by existing.
 * Project files under `.nocowboy/rules/` are deliberately NOT here — editing a
 * rule is a real source change that must invalidate a proof.
 */
export const HARNESS_STATE_DIRS = [".nocowboy/cache", ".nocowboy/worktrees", ".nocowboy/audit"] as const
/** The one command this cache knows: the complete suite, no positional filter. */
export const FULL_SUITE = "full-suite"
export const KEEP_TREES = 6

export interface FullSuiteProof {
  tree: string
  command: typeof FULL_SUITE
  at: string
  ok: boolean
}

/** `NOCOWBOY_TEST_NO_CACHE=1` disables the proof for one run. */
export function testCacheDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["NOCOWBOY_TEST_NO_CACHE"] === "1"
}

/**
 * True when the working tree has no uncommitted changes.
 *
 * A dirty tree means an edit is in progress: a proof for `HEAD` would not
 * describe the code that would actually run, so it is neither read nor written.
 * A git error is treated as "not clean" — refusing to serve is the safe answer.
 */
export function cleanWorkingTree(root: string): boolean {
  const status = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
    killSignal: "SIGKILL",
  })
  if (status.exitCode !== 0) return false
  // Harness runtime state (the proof itself, worktrees, audit records) is not
  // source: only real working-tree changes make the tree dirty.
  const lines = new TextDecoder().decode(status.stdout).split("\n").filter(Boolean)
  return lines.every(isHarnessStateEntry)
}

/** A porcelain line that only touches harness runtime state (never source). */
export function isHarnessStateEntry(line: string): boolean {
  const rest = line.slice(3)
  const target = rest.includes(" -> ") ? rest.slice(rest.lastIndexOf(" -> ") + 4) : rest
  const normalized = target.replace(/^"|"$/g, "")
  return HARNESS_STATE_DIRS.some((dir) => normalized === dir || normalized.startsWith(dir + "/"))
}

function proofFile(root: string, tree: string): string {
  return path.join(root, TEST_CACHE_DIR, tree, `${FULL_SUITE}.json`)
}

/**
 * Read the proof for this tree. Only an `ok` proof is returned; a missing,
 * corrupt or foreign entry is `undefined` and the suite runs.
 */
export function readFullSuiteProof(root: string): FullSuiteProof | undefined {
  const tree = codeTree(root)
  if (!tree) return undefined
  const file = proofFile(root, tree)
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<FullSuiteProof>
    if (parsed.tree !== tree) return undefined
    if (parsed.command !== FULL_SUITE) return undefined
    if (parsed.ok !== true) return undefined
    return { tree, command: FULL_SUITE, at: typeof parsed.at === "string" ? parsed.at : "", ok: true }
  } catch {
    return undefined
  }
}

/**
 * Store a proof for this tree. No-op when git cannot name the tree or when the
 * working tree is dirty: a proof must describe committed code.
 */
export function writeFullSuiteProof(root: string): void {
  const tree = codeTree(root)
  if (!tree) return
  if (!cleanWorkingTree(root)) return
  const file = proofFile(root, tree)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ tree, command: FULL_SUITE, at: new Date().toISOString(), ok: true }))
    pruneTestTrees(root)
  } catch {
    // The proof is an optimization: a read-only checkout still runs the suite.
  }
}

/** Keep the `KEEP_TREES` newest trees; older evidence is no longer reachable. */
export function pruneTestTrees(root: string, keep = KEEP_TREES): void {
  const dir = path.join(root, TEST_CACHE_DIR)
  if (!existsSync(dir)) return
  try {
    const trees = readdirSync(dir)
      .map((name) => {
        const full = path.join(dir, name)
        const stat = statSync(full)
        return stat.isDirectory() ? { full, at: stat.mtimeMs } : undefined
      })
      .filter((item): item is { full: string; at: number } => item !== undefined)
      .sort((a, b) => b.at - a.at)
    for (const stale of trees.slice(keep)) rmSync(stale.full, { recursive: true, force: true })
  } catch {
    // Pruning is housekeeping; a failure must never break a run.
  }
}

/**
 * The reuse decision, isolated from the runner so it is testable without spawning.
 *
 * Reuse only for a full, non-CI, non-forced run on a clean tree with an `ok`
 * proof. Every other case runs the suite.
 */
export function shouldReuseFullSuiteProof(input: {
  patterns: readonly string[]
  ci: boolean
  force: boolean
  env: NodeJS.ProcessEnv
  clean: boolean
  proof: FullSuiteProof | undefined
}): boolean {
  if (input.patterns.length > 0) return false
  if (input.ci) return false
  if (input.force) return false
  if (testCacheDisabled(input.env)) return false
  if (!input.clean) return false
  return input.proof?.ok === true
}

/**
 * The write decision: only a clean, green, non-CI full run is a proof.
 *
 * `NOCOWBOY_TEST_NO_CACHE=1` disables the cache for the whole run — a run that
 * asked not to touch the cache must not leave one behind either.
 */
export function shouldWriteFullSuiteProof(input: {
  patterns: readonly string[]
  ci: boolean
  failures: number
  clean: boolean
  env: NodeJS.ProcessEnv
}): boolean {
  if (input.patterns.length > 0) return false
  if (input.ci) return false
  if (input.failures !== 0) return false
  if (testCacheDisabled(input.env)) return false
  return input.clean
}

/** The visible reuse line: a cached proof is reported, never silently green. */
export function provedLine(at?: string): string {
  return at ? `⟳ full suite proved on this tree at ${at}` : "⟳ full suite proved on this tree"
}
