import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { commitWorkingTree, type CommitProgress } from "@/nocowboy/git/commit-clean"

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function repo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nocowboy-commit-progress-"))
  dirs.push(dir)
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir })
  Bun.spawnSync(["git", "config", "user.email", "test@example.com"], { cwd: dir })
  Bun.spawnSync(["git", "config", "user.name", "Test"], { cwd: dir })
  Bun.spawnSync(["git", "config", "commit.gpgsign", "false"], { cwd: dir })
  Bun.spawnSync(["git", "config", "core.hooksPath", ".git/hooks"], { cwd: dir })
  return dir
}

describe("commitWorkingTree progress", () => {
  it("reports every stage and streams pre-commit hook output", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    const hook = path.join(dir, ".git", "hooks", "pre-commit")
    await writeFile(hook, "#!/bin/sh\necho hook-output\n", { mode: 0o755 })

    const events: CommitProgress[] = []
    const result = await commitWorkingTree(dir, {
      generate: async () => "feat: stream progress\n\nbody",
      onProgress: (event) => events.push(event),
    })

    expect(result.ok).toBe(true)
    const phases = events.map((event) => event.phase)
    expect(phases).toContain("start")
    expect(phases).toContain("stage")
    expect(phases).toContain("generate")
    expect(phases).toContain("commit")
    expect(phases).toContain("done")
    expect(events.filter((event) => event.phase === "output").map((event) => event.line).join("")).toContain(
      "hook-output",
    )
    expect(events.at(-1)?.line).toContain("Закоммичено")
  })

  it("warns when generation produces no output for the stall threshold", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")

    const events: CommitProgress[] = []
    const result = await commitWorkingTree(dir, {
      generate: async () => {
        await new Promise((resolve) => setTimeout(resolve, 350))
        return "feat: slow\n\nbody"
      },
      stallMs: 100,
      onProgress: (event) => events.push(event),
    })

    expect(result.ok).toBe(true)
    expect(events.some((event) => event.phase === "stall" && event.line.includes("нет вывода"))).toBe(true)
  })

  it("reports a failure as an error event, not as silence", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    const hook = path.join(dir, ".git", "hooks", "pre-commit")
    await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 })

    const events: CommitProgress[] = []
    const result = await commitWorkingTree(dir, {
      generate: async () => "feat: hooks fail\n\nbody",
      onProgress: (event) => events.push(event),
    })

    expect(result.ok).toBe(false)
    expect(events.some((event) => event.phase === "error")).toBe(true)
  })
})
