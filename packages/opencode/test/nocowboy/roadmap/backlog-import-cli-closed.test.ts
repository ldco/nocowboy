/**
 * The CLI cannot import the human backlog — not even from a real terminal.
 *
 * 2026-11-14: `process.stdin.isTTY` was the gate, and `script -qec '<cmd>'
 * /dev/null` allocates a pty, so a piped "y" answered the confirmation and an
 * agent imported 47 tickets with no human. The CLI path is now closed; only the
 * TUI control (which mints the one-shot approval the RPC requires) can import.
 */
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const APP = join(import.meta.dir, "../../../../..")
const CLI = join(APP, "packages/opencode/src/index.ts")

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "backlog-cli-"))
  mkdirSync(join(root, "docs/backlog"), { recursive: true })
  writeFileSync(
    join(root, "docs/roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0", date: "2026-01-01", description: "t" }], features: [], status_model: "v1" }),
    "utf8",
  )
  writeFileSync(join(root, "docs/backlog/T-01.md"), "# T-01 — ticket\n\nbody\n", "utf8")
  for (const args of [
    ["git", "init", "-q", "."],
    ["git", "add", "-A"],
    ["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
  ]) {
    Bun.spawnSync(args, { cwd: root, stdout: "pipe", stderr: "pipe" })
  }
  return root
}

describe("backlog import is not reachable from the CLI", () => {
  test(
    "a pty with a piped yes still refuses and writes nothing",
    () => {
      const root = project()
      const before = readFileSync(join(root, "docs/roadmap.json"), "utf8")
      // Exactly the bypass that worked: allocate a terminal, answer the prompt.
      const command = `printf 'y\\n' | script -qec "bun run --conditions=browser ${CLI} roadmap import" /dev/null`
      const result = Bun.spawnSync(["bash", "-lc", command], { cwd: root, stdout: "pipe", stderr: "pipe" })

      const output = result.stdout.toString() + result.stderr.toString()
      expect(result.exitCode).not.toBe(0)
      expect(output).toContain("not available from the command line")

      // Nothing moved, nothing appended, no import commit.
      expect(readFileSync(join(root, "docs/roadmap.json"), "utf8")).toBe(before)
      expect(readFileSync(join(root, "docs/backlog/T-01.md"), "utf8")).toContain("body")
      const log = Bun.spawnSync(["git", "log", "--oneline"], { cwd: root, stdout: "pipe" })
      expect(log.stdout.toString().trim().split("\n")).toHaveLength(1)
    },
    120_000,
  )
})
