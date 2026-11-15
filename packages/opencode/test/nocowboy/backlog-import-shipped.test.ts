// ADR-030, import side: a ticket for a shipped release refuses the batch before
// any write, so the plan and the inbox cannot diverge.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { importBacklog } from "@/nocowboy/roadmap/backlog-import"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A project whose last claimed release is v1.0.0. */
function project(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-shipped-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog", "1.0.0"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0", description: "one" }], features: [] }, null, 2) + "\n",
  )
  writeFileSync(
    path.join(root, "docs", "backlog", "1.0.0", "leftover.md"),
    "# Leftover\n\n## Проверка\n\n```bash\nbun test test/nocowboy/backlog-import.test.ts\n```\n",
  )
  return root
}

describe("import of a shipped release", () => {
  it("refuses before writing the roadmap and leaves the ticket in the inbox", () => {
    const root = project()
    const roadmapFile = path.join(root, "docs", "roadmap.json")
    const before = readFileSync(roadmapFile, "utf-8")

    const result = importBacklog(root)

    expect(result.ok).toBe(false)
    expect(result.message).toContain("already shipped")
    expect(result.message).toContain("docs/backlog/finished/1.0.0/")
    expect(readFileSync(roadmapFile, "utf-8")).toBe(before)
    expect(existsSync(path.join(root, "docs", "backlog", "1.0.0", "leftover.md"))).toBe(true)
    expect(existsSync(path.join(root, "docs", "backlog", "working"))).toBe(false)
  })
})
