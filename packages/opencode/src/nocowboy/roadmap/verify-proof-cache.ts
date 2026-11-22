/**
 * A verify proof keyed by the code tree it proved (ADR-031 D2).
 *
 * `WaveContext.cache` is a per-wave `Map`: it dedupes the same command inside one
 * run and dies with it. PM4 ran four completion audits in two hours and paid the
 * full suite again for every unchanged command in each of them.
 *
 * The key is the git tree of `HEAD` with `BUILTIN_COMMIT_PATHS` removed — the
 * files the harness rewrites itself after every checkpoint. Without that
 * exclusion the wave's own metadata commit changes the key and invalidates the
 * proofs it just earned, which is the loop being fixed.
 *
 * Only an `ok` verdict is ever served. A failure is retried on every run until
 * the code changes; it is stored so a second failure on the same tree can be
 * recognized as a flake instead of a fresh defect.
 *
 * `.nocowboy/cache/` is harness state, not project metadata: it is never
 * committed and never part of the drift contract.
 */

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { BUILTIN_COMMIT_PATHS } from "./metadata"
import type { VerifierRunResult } from "./audit/verifier-process"

export const CACHE_DIR = path.join(".nocowboy", "cache", "verify")
export const KEEP_TREES = 6
/** A stored verdict only needs its tail: the full log of a passing suite is not proof. */
const MAX_OUTPUT = 4000

export interface ProofEntry {
  tree: string
  command: string
  at: string
  verdict: VerifierRunResult
  /** Consecutive failures of this command on this tree. */
  failStreak: number
}

/** `NOCOWBOY_NO_VERIFY_CACHE=1` turns the cache off for one run. */
export function cacheDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["NOCOWBOY_NO_VERIFY_CACHE"] === "1"
}

/** True when a stored entry may be served instead of running the command again. */
export function reusable(entry: ProofEntry | undefined): entry is ProofEntry {
  return !!entry && entry.verdict.ok && !entry.verdict.timedOut && !entry.verdict.cancelled
}

function isMetadataPath(file: string): boolean {
  return BUILTIN_COMMIT_PATHS.some((allowed) => file === allowed || file.startsWith(allowed + "/"))
}

/**
 * A stable key for the tree the proof applies to, or `""` when git cannot answer
 * (a non-git checkout or a repo with no commit): the caller then skips the cache
 * rather than guessing a key.
 */
export function codeTree(root: string): string {
  const listed = Bun.spawnSync(["git", "ls-tree", "-r", "-z", "HEAD"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
    killSignal: "SIGKILL",
  })
  if (listed.exitCode !== 0) return ""
  const text = new TextDecoder().decode(listed.stdout)
  const hash = createHash("sha256")
  let counted = 0
  for (const entry of text.split("\0")) {
    if (!entry) continue
    const tab = entry.indexOf("\t")
    if (tab < 0) continue
    const file = entry.slice(tab + 1)
    if (isMetadataPath(file)) continue
    hash.update(entry)
    hash.update("\n")
    counted += 1
  }
  return counted > 0 ? hash.digest("hex").slice(0, 16) : ""
}

function commandKey(command: string): string {
  return createHash("sha256").update(command).digest("hex").slice(0, 32)
}

function entryPath(root: string, tree: string, command: string): string {
  return path.join(root, CACHE_DIR, tree, `${commandKey(command)}.json`)
}

/** Read a stored proof; a corrupt or foreign entry is ignored, never trusted. */
export function readProof(root: string, tree: string, command: string): ProofEntry | undefined {
  if (!tree || cacheDisabled()) return undefined
  const file = entryPath(root, tree, command)
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ProofEntry>
    if (parsed.tree !== tree || parsed.command !== command) return undefined
    if (!parsed.verdict || typeof parsed.verdict.ok !== "boolean") return undefined
    return {
      tree,
      command,
      at: typeof parsed.at === "string" ? parsed.at : "",
      verdict: parsed.verdict,
      failStreak: typeof parsed.failStreak === "number" ? parsed.failStreak : 0,
    }
  } catch {
    // A truncated write (killed process) is not a proof: run the command again.
    return undefined
  }
}

/** Store one verdict. Timeout, cancel and signal kills are not verdicts. */
export function writeProof(root: string, entry: ProofEntry): void {
  if (!entry.tree || cacheDisabled()) return
  const { verdict } = entry
  if (verdict.timedOut || verdict.cancelled) return
  const stored: ProofEntry = {
    ...entry,
    verdict: { ...verdict, output: verdict.output.slice(-MAX_OUTPUT) },
  }
  const file = entryPath(root, entry.tree, entry.command)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(stored))
    pruneTrees(root)
  } catch {
    // The cache is an optimization: a read-only checkout still audits correctly.
  }
}

let pruned = false

/** Keep the `KEEP_TREES` newest trees; older evidence is no longer reachable. */
export function pruneTrees(root: string, keep = KEEP_TREES): void {
  if (pruned) return
  pruned = true
  const dir = path.join(root, CACHE_DIR)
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
    // Pruning is housekeeping; a failure must never break an audit.
  }
}

/** Test seam: the process-level "already pruned" latch. */
export function resetPruneLatch(): void {
  pruned = false
}
