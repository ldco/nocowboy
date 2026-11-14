import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { formatImportResult, importBacklog } from "@/nocowboy/roadmap/backlog-import"

const roots: string[] = []

function tmpProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-refusal-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features: [{ id: "existing", title: "Existing", status: "planned" }] }, null, 2) + "\n",
  )
  return root
}

/** A ticket the importer will plan: without a runnable proof the import refuses it. */
const PROOF = "\n## Проверка\n\n```bash\nbun test test/nocowboy/backlog-import.test.ts\n```\n"

function writeIdea(root: string, name: string, text: string, verify = true): string {
  const file = path.join(root, "docs", "backlog", name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, verify ? text + PROOF : text)
  return file
}

function readRoadmap(root: string): any {
  return JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("import refuses a batch it cannot prove", () => {
  it("refuses the whole batch and leaves roadmap and inbox untouched", () => {
    const root = tmpProject()
    const before = readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")
    const file = writeIdea(root, "1.28.0/no-proof.md", "# No proof\n", false)

    const result = importBacklog(root)

    expect(result.ok).toBe(false)
    expect(result.added).toBe(0)
    expect(result.moved).toBe(0)
    expect(result.unverifiable).toEqual(["no-proof"])
    const text = formatImportResult(result)
    expect(text).toContain("no runnable verify directive")
    expect(text).toContain("No proof (no-proof)")
    expect(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).toBe(before)
    expect(existsSync(file)).toBe(true)
    expect(existsSync(path.join(root, "docs", "backlog", "working"))).toBe(false)
  })

  it("is atomic: one unprovable ticket blocks the provable ones too", () => {
    const root = tmpProject()
    const good = writeIdea(root, "good.md", "# Good\n")
    const bad = writeIdea(root, "bad.md", "# Bad\n", false)

    const result = importBacklog(root)

    expect(result.ok).toBe(false)
    expect(result.moved).toBe(0)
    expect(existsSync(good)).toBe(true)
    expect(existsSync(bad)).toBe(true)
    expect(readRoadmap(root).features).toHaveLength(1)
  })

  it("imports when every ticket carries a runnable proof", () => {
    const root = tmpProject()
    writeIdea(root, "good.md", "# Good\n")

    const result = importBacklog(root)

    expect(result.ok).toBe(true)
    expect(result.unverifiable).toEqual([])
    const feature = readRoadmap(root).features.find((entry: any) => entry.id === "good")
    expect(feature.verify).toEqual([{ type: "cmd", command: "bun test test/nocowboy/backlog-import.test.ts" }])
  })
})
