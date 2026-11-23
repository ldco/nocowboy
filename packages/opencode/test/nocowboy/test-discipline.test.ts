// ADR-033: a full test-suite run is a milestone event. A proof keyed by the
// code tree lets a second full run on unchanged, clean code report `proved`
// instead of paying minutes for a verdict that cannot differ. A failure and a
// dirty working tree always re-run; CI and --force bypass the proof.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  cleanWorkingTree,
  isHarnessStateEntry,
  provedLine,
  readFullSuiteProof,
  shouldReuseFullSuiteProof,
  shouldWriteFullSuiteProof,
  testCacheDisabled,
  writeFullSuiteProof,
  type FullSuiteProof,
} from "../../src/nocowboy/test-discipline"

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
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-test-discipline-"))
  roots.push(root)
  git(root, "init", "-q")
  writeFileSync(path.join(root, "src.ts"), "export const a = 1\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "init")
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("cleanWorkingTree", () => {
  it("is true on a committed repo and false after an uncommitted edit", () => {
    const root = repo()
    expect(cleanWorkingTree(root)).toBe(true)

    writeFileSync(path.join(root, "src.ts"), "export const a = 2\n")
    expect(cleanWorkingTree(root)).toBe(false)

    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "edit")
    expect(cleanWorkingTree(root)).toBe(true)
  })
})

describe("full-suite proof", () => {
  it("serves an ok proof on the same tree and drops it when the code changes", () => {
    const root = repo()
    expect(readFullSuiteProof(root)).toBeUndefined()

    writeFullSuiteProof(root)
    expect(readFullSuiteProof(root)?.ok).toBe(true)

    writeFileSync(path.join(root, "src.ts"), "export const a = 2\n")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "change")
    expect(readFullSuiteProof(root)).toBeUndefined()
  })

  it("does not write a proof when the working tree is dirty", () => {
    const root = repo()
    writeFileSync(path.join(root, "dirty.txt"), "x\n")
    writeFullSuiteProof(root)
    expect(readFullSuiteProof(root)).toBeUndefined()
  })
})

describe("runner decision over a real repo", () => {
  it("reuses a written proof on a clean tree and drops it after an edit", () => {
    const root = repo()
    writeFullSuiteProof(root)

    const reused = shouldReuseFullSuiteProof({
      patterns: [],
      ci: false,
      force: false,
      env: {},
      clean: cleanWorkingTree(root),
      proof: readFullSuiteProof(root),
    })
    expect(reused).toBe(true)
    expect(provedLine(readFullSuiteProof(root)?.at)).toContain("proved on this tree")

    writeFileSync(path.join(root, "src.ts"), "export const a = 9\n")
    const afterEdit = shouldReuseFullSuiteProof({
      patterns: [],
      ci: false,
      force: false,
      env: {},
      clean: cleanWorkingTree(root),
      proof: readFullSuiteProof(root),
    })
    expect(afterEdit).toBe(false)
  })
})

describe("shouldReuseFullSuiteProof", () => {
  const proof: FullSuiteProof = { tree: "abc", command: "full-suite", at: "2026-01-01T00:00:00.000Z", ok: true }
  const base = { patterns: [] as string[], ci: false, force: false, env: {} as NodeJS.ProcessEnv, clean: true, proof }

  it("reuses only a full, non-CI, non-forced run on a clean tree with an ok proof", () => {
    expect(shouldReuseFullSuiteProof(base)).toBe(true)
  })

  it("never reuses a targeted run, CI, --force, a dirty tree, a disabled cache or a missing proof", () => {
    expect(shouldReuseFullSuiteProof({ ...base, patterns: ["test/foo"] })).toBe(false)
    expect(shouldReuseFullSuiteProof({ ...base, ci: true })).toBe(false)
    expect(shouldReuseFullSuiteProof({ ...base, force: true })).toBe(false)
    expect(shouldReuseFullSuiteProof({ ...base, env: { NOCOWBOY_TEST_NO_CACHE: "1" } })).toBe(false)
    expect(shouldReuseFullSuiteProof({ ...base, clean: false })).toBe(false)
    expect(shouldReuseFullSuiteProof({ ...base, proof: undefined })).toBe(false)
  })
})

describe("shouldWriteFullSuiteProof", () => {
  const base = { patterns: [] as string[], ci: false, failures: 0, clean: true, env: {} as NodeJS.ProcessEnv }

  it("stores only a clean, green, non-CI full run", () => {
    expect(shouldWriteFullSuiteProof(base)).toBe(true)
  })

  it("never stores a failure, CI, a dirty tree, a targeted run or a disabled cache", () => {
    expect(shouldWriteFullSuiteProof({ ...base, failures: 1 })).toBe(false)
    expect(shouldWriteFullSuiteProof({ ...base, ci: true })).toBe(false)
    expect(shouldWriteFullSuiteProof({ ...base, clean: false })).toBe(false)
    expect(shouldWriteFullSuiteProof({ ...base, patterns: ["test/foo"] })).toBe(false)
    expect(shouldWriteFullSuiteProof({ ...base, env: { NOCOWBOY_TEST_NO_CACHE: "1" } })).toBe(false)
  })
})

describe("isHarnessStateEntry", () => {
  // Harness runtime state must never dirty the tree, and must never be able to
  // make a proof invalidate itself. Real source — including rules — must.
  it("ignores harness runtime state only", () => {
    expect(isHarnessStateEntry("?? .nocowboy/cache/test/abc/full-suite.json")).toBe(true)
    expect(isHarnessStateEntry(" M .nocowboy/worktrees/item/src/x.ts")).toBe(true)
    expect(isHarnessStateEntry("?? .nocowboy/audit/records/x.json")).toBe(true)
    expect(isHarnessStateEntry("?? .nocowboy/cache")).toBe(true)
  })

  it("treats rules and ordinary source as source", () => {
    expect(isHarnessStateEntry(" M .nocowboy/rules/test-discipline.md")).toBe(false)
    expect(isHarnessStateEntry("?? packages/opencode/src/x.ts")).toBe(false)
    expect(isHarnessStateEntry("?? .nocowboy/cachex/y.json")).toBe(false)
  })

  it("normalizes rename lines and quoted paths", () => {
    expect(isHarnessStateEntry("R  .nocowboy/cache/a.json -> .nocowboy/cache/b.json")).toBe(true)
    expect(isHarnessStateEntry('R  "old name.ts" -> ".nocowboy/cache/test/x/full-suite.json"')).toBe(true)
    expect(isHarnessStateEntry('R  .nocowboy/cache/a.json -> "src/x.ts"')).toBe(false)
  })
})

describe("testCacheDisabled", () => {
  it("is off unless the run says so", () => {
    expect(testCacheDisabled({})).toBe(false)
    expect(testCacheDisabled({ NOCOWBOY_TEST_NO_CACHE: "1" })).toBe(true)
  })
})

describe("provedLine", () => {
  it("names the proof visibly, never silently green", () => {
    expect(provedLine()).toBe("⟳ full suite proved on this tree")
    expect(provedLine("2026-01-01T00:00:00.000Z")).toContain("proved on this tree at 2026-01-01T00:00:00.000Z")
  })
})
