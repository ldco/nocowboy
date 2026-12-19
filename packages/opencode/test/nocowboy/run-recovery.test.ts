import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { recoverRun, readRunEvents, readRunMeta } from "@/nocowboy/run/recovery"
import * as RunnerQueue from "@/nocowboy/roadmap/runner-queue"

const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-run-recovery-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

function worktree(root: string, id: string): string {
  const directory = path.join(root, ".nocowboy", "worktrees", id)
  mkdirSync(path.dirname(directory), { recursive: true })
  git(root, "worktree", "add", "-q", "-b", `task/${id}`, directory)
  return directory
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("NC-3 run crash recovery", () => {
  it("discards stuck worktrees and branches of a killed run and records repair: cleaned", async () => {
    const root = tmpRepo()
    const stuck = worktree(root, "stuck")
    writeFileSync(path.join(stuck, "half-written.ts"), "export const broken = true\n")
    git(root, "branch", "task/orphan")
    mkdirSync(path.join(root, ".nocowboy", "worktrees", "orphan-dir"), { recursive: true })

    const result = await recoverRun({ root })

    expect(result.ok).toBe(true)
    expect(result.cleaned).toBe(true)
    expect(result.repair).toBe("cleaned")
    expect(result.worktrees).toContain("stuck")
    expect(result.branches).toContain("task/orphan")
    expect(result.orphanDirs).toContain("orphan-dir")
    expect(existsSync(stuck)).toBe(false)
    expect(existsSync(path.join(root, ".nocowboy", "worktrees", "orphan-dir"))).toBe(false)
    expect(git(root, "branch", "--list", "task/*")).toBe("")
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("")

    expect(readRunMeta(root).repair).toBe("cleaned")
    const events = readRunEvents(root)
    expect(events).toHaveLength(1)
    expect(events[0]?.repair).toBe("cleaned")
    expect(events[0]?.worktrees).toContain("stuck")
  })

  it("keeps a worktree whose runner claim is still live", async () => {
    const root = tmpRepo()
    const live = worktree(root, "live")
    RunnerQueue.claimItem(root, "live", { id: "runner-live" }, { leaseMs: 60_000 })

    const result = await recoverRun({ root })

    expect(result.ok).toBe(true)
    expect(result.cleaned).toBe(false)
    expect(result.repair).toBe("none")
    expect(existsSync(live)).toBe(true)
    expect(git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/task/")).toBe("task/live")
    expect(readRunMeta(root).repair).toBeUndefined()
    expect(readRunEvents(root)).toEqual([])
  })

  it("reports uncommitted trunk changes without destroying them", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "human-note.txt"), "keep me\n")

    const result = await recoverRun({ root })

    expect(result.ok).toBe(true)
    expect(result.cleaned).toBe(false)
    expect(result.trunkDirty).toContain("human-note.txt")
    expect(existsSync(path.join(root, "human-note.txt"))).toBe(true)
  })
})
