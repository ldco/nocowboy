import { afterEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { commitWorkingTree, deterministicMessage, isLowQuality, isSensitivePath, stagedMessage } from "@/nocowboy/git/commit-clean"

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function repo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nocowboy-commit-clean-"))
  dirs.push(dir)
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir })
  Bun.spawnSync(["git", "config", "user.email", "test@example.com"], { cwd: dir })
  Bun.spawnSync(["git", "config", "user.name", "Test"], { cwd: dir })
  Bun.spawnSync(["git", "config", "commit.gpgsign", "false"], { cwd: dir })
  return dir
}

function status(cwd: string): string {
  return Bun.spawnSync(["git", "status", "--porcelain"], { cwd }).stdout.toString().trim()
}

describe("isSensitivePath", () => {
  it("blocks env files and private keys", () => {
    expect(isSensitivePath(".env")).toBe(true)
    expect(isSensitivePath("config/.env.local")).toBe(true)
    expect(isSensitivePath("certs/server.pem")).toBe(true)
    expect(isSensitivePath("deploy/id_rsa")).toBe(true)
    expect(isSensitivePath("secrets.json")).toBe(true)
  })

  it("allows committed templates and ordinary files", () => {
    expect(isSensitivePath(".env.example")).toBe(false)
    expect(isSensitivePath(".env.sample")).toBe(false)
    expect(isSensitivePath("src/index.ts")).toBe(false)
    expect(isSensitivePath("docs/key.md")).toBe(false)
  })
})

describe("deterministicMessage", () => {
  it("picks a conventional type from the changed paths", () => {
    expect(deterministicMessage(["docs/a.md"])).toStartWith("docs: ")
    expect(deterministicMessage(["test/a.test.ts"])).toStartWith("test: ")
    expect(deterministicMessage(["src/a.ts"])).toStartWith("chore(files): ")
    expect(deterministicMessage(["docs/a.md", "src/a.ts"])).toStartWith("chore(files): ")
  })

  it("never emits the rejected refresh shape", () => {
    const message = deterministicMessage(["docs/a.md", "src/a.ts", "test/a.test.ts"])
    expect(message.split("\n")[0]).not.toMatch(/^(chore|docs|test)(\([^)]*\))?: (refresh|update|change)\b/i)
    expect(isLowQuality(message, 3)).toBe(false)
  })

  it("never reduces the subject to a file count", () => {
    const message = deterministicMessage(["packages/opencode/src/a.ts", "packages/opencode/test/a.test.ts", "docs/a.md"])
    expect(message.split("\n")[0]).not.toMatch(/update \d+ files?/i)
    expect(message.split("\n")[0]).toContain("opencode")
  })

  it("names the areas and lists the changed paths", () => {
    const message = deterministicMessage([
      "packages/opencode/src/nocowboy/components/a.tsx",
      "packages/opencode/test/a.test.ts",
      "docs/a.md",
    ])
    expect(message).toContain("Areas:")
    expect(message).toContain("- opencode tui: 1 file")
    expect(message).toContain("- tests: 1 file")
    expect(message).toContain("- docs: 1 file")
    expect(message).toContain("Changed paths:")
  })
})

describe("isLowQuality", () => {
  it("rejects the generic file-count subject", () => {
    expect(isLowQuality("chore: update 65 files", 65)).toBe(true)
    expect(isLowQuality("chore: update 1 file", 1)).toBe(true)
  })

  it("rejects the area-list subject that described nothing", () => {
    // The exact message that reached history on 2026-11-12: areas only.
    expect(isLowQuality("chore: refresh opencode, tests, docs and more", 21)).toBe(true)
    expect(isLowQuality("chore: refresh docs", 4)).toBe(true)
    expect(isLowQuality("docs: refresh documentation\n\nbody", 4)).toBe(true)
    expect(isLowQuality("docs(adr): name the continuity invariant\n\n- P13 is now enforced", 4)).toBe(false)
  })

  it("rejects a multi-file message without a body", () => {
    expect(isLowQuality("feat(tui): add hover tips", 10)).toBe(true)
    expect(isLowQuality("feat(tui): add hover tips\n\n- unify hover\n- remove the footer", 10)).toBe(false)
  })

  it("accepts a one-line message for a small change", () => {
    expect(isLowQuality("fix(cli): correct exit code", 1)).toBe(false)
  })
})

describe("stagedMessage", () => {
  it("names what the diff adds, not the paths", async () => {
    const dir = await repo()
    await mkdir(path.join(dir, "docs"), { recursive: true })
    await mkdir(path.join(dir, "src"), { recursive: true })
    await writeFile(path.join(dir, "docs", "adr-017.md"), "# ADR-017\n")
    await writeFile(path.join(dir, "src", "checkpoint.ts"), "export const BASE = 1\n")
    await writeFile(path.join(dir, "src", "schema.sql"), "CREATE TABLE base_table (id text);\n")
    Bun.spawnSync(["git", "add", "-A"], { cwd: dir })
    Bun.spawnSync(["git", "commit", "-q", "-m", "init"], { cwd: dir })

    await writeFile(path.join(dir, "src", "checkpoint.ts"), "export const CRASH_RESTART_LIMIT = 1\nexport async function abandonOrphans() {}\n")
    await writeFile(path.join(dir, "src", "schema.sql"), "CREATE TABLE run_checkpoint (id text PRIMARY KEY);\nCREATE INDEX run_checkpoint_state_idx ON run_checkpoint(state);\n")
    await writeFile(path.join(dir, "docs", "adr-017.md"), "# ADR-017\n\n## Continuity invariant\n")
    Bun.spawnSync(["git", "add", "-A"], { cwd: dir })

    const message = await stagedMessage(dir, ["src/checkpoint.ts", "src/schema.sql", "docs/adr-017.md"])
    const subject = message.split("\n")[0]!
    expect(subject).not.toMatch(/^(chore|docs|test)(\([^)]*\))?: (refresh|update|change)\b/i)
    expect(subject).toMatch(/^(feat|fix|docs|test)\(/)
    // The content, not the paths: the table and the continuity heading.
    expect(message).toContain("run_checkpoint table")
    expect(message).toContain("Continuity invariant")
    expect(message).toContain("Areas:")
    expect(message).toContain("Changed paths (3)")
    expect(message).toMatch(/\+\d+\/-\d+/)
  })

  it("falls back to the composition only when the diff is unreadable", async () => {
    const dir = await repo()
    const message = await stagedMessage(dir, ["a.ts"])
    expect(message.split("\n")[0]).toStartWith("chore(files): ")
  })
})

describe("commitWorkingTree", () => {
  it("commits the whole tree, reports the SHA, and leaves it clean", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    await writeFile(path.join(dir, "b.txt"), "world\n")

    const result = await commitWorkingTree(dir, { generate: async () => "feat: add two files" })

    expect(result.ok).toBe(true)
    expect(result.sha).toBeTruthy()
    expect(result.subject).toBe("feat: add two files")
    expect(result.files).toBe(2)
    expect(result.message).toContain("feat: add two files")
    expect(status(dir)).toBe("")
  })

  it("does nothing and creates no commit when the tree is already clean", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    await commitWorkingTree(dir, { generate: async () => "chore: first" })

    const before = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim()
    const result = await commitWorkingTree(dir, { generate: async () => "chore: second" })
    const after = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim()

    expect(result).toMatchObject({ ok: true, clean: true })
    expect(result.message).toContain("Nothing to commit")
    expect(after).toBe(before)
  })

  it("refuses to commit a secret, unstages it, and commits nothing", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    await writeFile(path.join(dir, ".env"), "TOKEN=secret\n")

    const result = await commitWorkingTree(dir, { generate: async () => "chore: should not run" })

    expect(result.ok).toBe(false)
    expect(result.message).toContain(".env")
    // Nothing committed and the secret is not staged.
    expect(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).exitCode).not.toBe(0)
    expect(status(dir)).toContain("?? .env")
  })
})

describe("commitWorkingTree safety", () => {
  it("does not bypass a failing pre-commit hook and changes nothing", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    // The developer machine may set a global core.hooksPath (this one does),
    // which would ignore .git/hooks. Pin the repo to its own hooks directory.
    Bun.spawnSync(["git", "config", "core.hooksPath", ".git/hooks"], { cwd: dir })
    const hook = path.join(dir, ".git", "hooks", "pre-commit")
    await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 })

    const result = await commitWorkingTree(dir, { generate: async () => "chore: hooks run" })

    expect(result.ok).toBe(false)
    expect(result.message).toContain("git commit")
    expect(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).exitCode).not.toBe(0)
    // The change is still staged, nothing was lost.
    expect(status(dir)).toContain("A  a.txt")
  })

  it("refuses to commit an unresolved merge conflict", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "base\n")
    await commitWorkingTree(dir, { generate: async () => "chore: base" })
    const branch = Bun.spawnSync(["git", "symbolic-ref", "--short", "HEAD"], { cwd: dir })
      .stdout.toString()
      .trim()

    Bun.spawnSync(["git", "checkout", "-q", "-b", "feature"], { cwd: dir })
    await writeFile(path.join(dir, "a.txt"), "feature\n")
    await commitWorkingTree(dir, { generate: async () => "chore: feature" })

    Bun.spawnSync(["git", "checkout", "-q", branch], { cwd: dir })
    await writeFile(path.join(dir, "a.txt"), "main\n")
    await commitWorkingTree(dir, { generate: async () => "chore: main" })

    // Conflicting merge leaves unmerged paths in the index.
    Bun.spawnSync(["git", "merge", "feature"], { cwd: dir })

    const result = await commitWorkingTree(dir, { generate: async () => "chore: should not run" })
    expect(result.ok).toBe(false)
    expect(result.message).toContain("Unresolved merge conflicts")
  })

  it("unstages only the files this click added when a secret is found", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "a.txt"), "hello\n")
    Bun.spawnSync(["git", "add", "a.txt"], { cwd: dir })
    await writeFile(path.join(dir, "b.txt"), "b\n")
    await writeFile(path.join(dir, ".env"), "TOKEN=secret\n")

    const result = await commitWorkingTree(dir, { generate: async () => "chore: should not run" })

    expect(result.ok).toBe(false)
    const porcelain = status(dir)
    // The human's own staging survives; the files added by this click do not.
    expect(porcelain).toContain("A  a.txt")
    expect(porcelain).toContain("?? b.txt")
    expect(porcelain).toContain("?? .env")
  })
})

describe("commitWorkingTree fallback message", () => {
  it("uses a diff-derived summary when the model fails, and says so", async () => {
    const dir = await repo()
    await writeFile(path.join(dir, "README.md"), "doc\n")
    await writeFile(path.join(dir, "b.ts"), "code\n")

    const result = await commitWorkingTree(dir, {
      generate: async () => {
        throw new Error("provider down")
      },
    })

    expect(result.ok).toBe(true)
    expect(result.fallback).toBe(true)
    expect(result.subject).not.toMatch(/update \d+ files?/i)
    expect(result.message).toContain("diff-derived summary")
    expect(result.subject).not.toMatch(/^(chore|docs|test)(\([^)]*\))?: (refresh|update|change)\b/i)
    expect(status(dir)).toBe("")
  })

  it("rejects a low-information model message instead of committing it", async () => {
    const dir = await repo()
    for (let i = 0; i < 4; i++) await writeFile(path.join(dir, `file-${i}.ts`), "code\n")

    const result = await commitWorkingTree(dir, {
      generate: async () => "chore: update 4 files",
    })

    expect(result.ok).toBe(true)
    expect(result.fallback).toBe(true)
    expect(result.subject).not.toBe("chore: update 4 files")
  })
})
