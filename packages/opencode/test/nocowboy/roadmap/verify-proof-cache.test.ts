// ADR-031 D2: a proof belongs to the code tree it proved. PM4 ran four completion
// audits in two hours and paid the full suite again for commands whose code had
// not changed — because the only cache lived and died with one wave.
//
// The key excludes the metadata the harness rewrites itself: without that, the
// wave's own checkpoint commit invalidates the proofs it just earned.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { verdictFor } from "../../../src/nocowboy/roadmap/audit/verifier-cached"
import {
  CACHE_DIR,
  cacheDisabled,
  codeTree,
  pruneTrees,
  readProof,
  resetPruneLatch,
  reusable,
  writeProof,
  type ProofEntry,
} from "../../../src/nocowboy/roadmap/verify-proof-cache"

const roots: string[] = []

function git(root: string, ...args: string[]): void {
  const proc = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@test", ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(proc.stderr)}`)
}

function repo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-proof-cache-"))
  roots.push(root)
  git(root, "init", "-q")
  writeFileSync(path.join(root, "src.ts"), "export const a = 1\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "init")
  return root
}

function entry(tree: string, over: Partial<ProofEntry> = {}): ProofEntry {
  return {
    tree,
    command: "bun test",
    at: "2026-01-01T00:00:00.000Z",
    verdict: {
      ok: true,
      code: 0,
      timedOut: false,
      cancelled: false,
      cancelReason: "",
      stdout: "",
      stderr: "",
      output: "",
      durationMs: 1,
    },
    failStreak: 0,
    ...over,
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  resetPruneLatch()
})

describe("codeTree", () => {
  it("is stable across a metadata-only commit", () => {
    const root = repo()
    const before = codeTree(root)
    mkdirSync(path.join(root, "docs"), { recursive: true })
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[]}')
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "checkpoint")

    expect(before).not.toBe("")
    expect(codeTree(root)).toBe(before)
  })

  it("changes when source changes", () => {
    const root = repo()
    const before = codeTree(root)
    writeFileSync(path.join(root, "src.ts"), "export const a = 2\n")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "change")

    expect(codeTree(root)).not.toBe(before)
  })

  it("answers empty outside a git checkout instead of guessing", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-no-git-"))
    roots.push(root)
    expect(codeTree(root)).toBe("")
  })
})

describe("proof store", () => {
  it("serves only an ok verdict, never a failure", () => {
    const root = repo()
    const tree = codeTree(root)
    writeProof(root, entry(tree))
    expect(reusable(readProof(root, tree, "bun test"))).toBe(true)

    const failed = entry(tree, {
      verdict: {
        ok: false,
        code: 1,
        timedOut: false,
        cancelled: false,
        cancelReason: "",
        stdout: "",
        stderr: "",
        output: "x",
        durationMs: 1,
      },
      failStreak: 1,
    })
    writeProof(root, failed)
    const stored = readProof(root, tree, "bun test")
    expect(stored?.verdict.ok).toBe(false)
    expect(reusable(stored)).toBe(false)
  })

  it("does not store a timeout or a cancelled run: neither is a verdict", () => {
    const root = repo()
    const tree = codeTree(root)
    writeProof(root, entry(tree, { verdict: { ...entry(tree).verdict, ok: false, timedOut: true, code: 124 } }))
    writeProof(root, entry(tree, { verdict: { ...entry(tree).verdict, ok: false, cancelled: true } }))

    expect(readProof(root, tree, "bun test")).toBeUndefined()
  })

  it("ignores a corrupt entry rather than trusting it", () => {
    const root = repo()
    const tree = codeTree(root)
    writeProof(root, entry(tree))
    const dir = path.join(root, CACHE_DIR, tree)
    const file = path.join(dir, readdirSync(dir)[0] as string)
    writeFileSync(file, "{not json")

    expect(readProof(root, tree, "bun test")).toBeUndefined()
  })

  it("refuses a foreign entry whose recorded tree does not match", () => {
    const root = repo()
    const tree = codeTree(root)
    writeProof(root, entry(tree))
    const dir = path.join(root, CACHE_DIR, tree)

    expect(readProof(root, "0123456789abcdef", "bun test")).toBeUndefined()
    expect(existsSync(dir)).toBe(true)
  })

  it("keeps only the newest trees", () => {
    const root = repo()
    const dir = path.join(root, CACHE_DIR)
    for (const name of ["a", "b", "c", "d"]) {
      mkdirSync(path.join(dir, name), { recursive: true })
      writeFileSync(path.join(dir, name, "x.json"), "{}")
    }
    pruneTrees(root, 2)

    expect(readdirSync(dir).sort()).toHaveLength(2)
  })
})

describe("cacheDisabled", () => {
  it("is off unless the run says so", () => {
    expect(cacheDisabled({})).toBe(false)
    expect(cacheDisabled({ NOCOWBOY_NO_VERIFY_CACHE: "1" })).toBe(true)
  })
})
