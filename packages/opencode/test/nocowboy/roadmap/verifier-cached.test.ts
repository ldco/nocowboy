// ADR-031 D2: a proof belongs to the code tree it proved, so a second wave over
// unchanged code reuses the verdict instead of paying for the command again.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { verdictFor } from "../../../src/nocowboy/roadmap/audit/verifier-cached"
import { resetPruneLatch } from "../../../src/nocowboy/roadmap/verify-proof-cache"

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
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-verdict-for-"))
  roots.push(root)
  git(root, "init", "-q")
  writeFileSync(path.join(root, "src.ts"), "export const a = 1\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "init")
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  resetPruneLatch()
})

describe("verdictFor", () => {
  it("runs a command once per tree and serves the proof on the second wave", async () => {
    const root = repo()
    const lines: string[] = []
    const first = await verdictFor({
      root,
      command: "true",
      timeoutMs: 5_000,
      onProgress: (line) => lines.push(line),
    })
    expect(first.cached).toBe(false)
    expect(first.result.ok).toBe(true)

    const second = await verdictFor({ root, command: "true", timeoutMs: 5_000, onProgress: (line) => lines.push(line) })
    expect(second.cached).toBe(true)
    expect(second.result.ok).toBe(true)
    expect(lines.join("")).toContain("proved on this tree")
  })

  it("never serves a stored failure: a failing command runs again", async () => {
    const root = repo()
    const first = await verdictFor({ root, command: "false", timeoutMs: 5_000 })
    expect(first.result.ok).toBe(false)
    expect(first.flake).toBe(false)

    const second = await verdictFor({ root, command: "false", timeoutMs: 5_000 })
    expect(second.cached).toBe(false)
    expect(second.flake).toBe(true)
  })
})
