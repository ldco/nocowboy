/**
 * The backlog-import approval must be minted in the realm that consumes it.
 *
 * 2026-11-15: the toolbar minted the one-shot token in the TUI thread while
 * session/prompt.ts consumed it in the server worker. A module-level Map is not
 * shared across JS realms, so every import was refused with "no human
 * approval". The token is now minted over the worker RPC, which owns the map.
 *
 * These checks are static on purpose: the bug was wiring, and a unit test
 * running inside one realm cannot observe a second module instance.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"

const src = path.resolve(import.meta.dir, "../../../src")

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? files(full) : [full]
  })
}

function read(relative: string): string {
  return readFileSync(path.join(src, relative), "utf8")
}

describe("backlog import approval realm", () => {
  test("the token is minted only by the server worker", () => {
    const minting = files(src)
      .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
      .filter((file) => readFileSync(file, "utf8").includes("issueBacklogImportApproval("))
      .map((file) => path.relative(src, file).split(path.sep).join("/"))
      .sort()

    // The guard owns the definition; the worker RPC module is the only caller.
    expect(minting).toEqual([
      "nocowboy/cli/cmd/tui/backlog-approval-rpc.ts",
      "nocowboy/roadmap/backlog-import-guard.ts",
    ])
  })

  test("the toolbar asks the worker realm instead of minting locally", () => {
    const toolbar = read("nocowboy/components/prompt-toolbar.tsx")

    expect(toolbar).toContain("useBacklogApproval")
    expect(toolbar).toContain("approval.mint")
    expect(toolbar).not.toContain("backlog-import-guard")
  })

  test("the worker exposes the RPC and the TUI thread calls it", () => {
    expect(read("nocowboy/cli/cmd/tui/worker.ts")).toContain("backlogApproval")
    expect(read("nocowboy/cli/cmd/tui/backlog-approval-rpc.ts")).toContain("issueBacklogImportApproval(input.scope)")

    const thread = read("nocowboy/cli/cmd/tui/thread.ts")
    expect(thread).toContain(`client.call("backlogApproval"`)
    expect(thread).toContain("createBacklogApprovalMinter")
    // The mint is bounded, so a wedged worker cannot hang the button.
    expect(read("nocowboy/cli/cmd/tui/backlog-approval-client.ts")).toContain("withTimeout(")
  })

  test("the approval is consumed before the import touches the roadmap", () => {
    const prompt = read("session/prompt.ts")
    const consume = prompt.indexOf("consumeBacklogImportApproval(")
    const importer = prompt.indexOf("importBacklog(roadmapRoot")

    expect(consume).toBeGreaterThan(-1)
    expect(importer).toBeGreaterThan(-1)
    expect(consume).toBeLessThan(importer)
    expect(prompt).toContain("BACKLOG_IMPORT_REJECTION")
  })
})
