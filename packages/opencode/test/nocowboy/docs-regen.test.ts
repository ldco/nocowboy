import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { regenerateRoadmapDocs } from "@/nocowboy/roadmap/docs-regen"

const roots: string[] = []

function tmp(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nc-docs-regen-"))
  roots.push(root)
  mkdirSync(path.join(root, "scripts"), { recursive: true })
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("roadmap docs regeneration", () => {
  it("runs the project generator and lets the generated view land in the tree", () => {
    const root = tmp()
    writeFileSync(
      path.join(root, "scripts", "generate-docs.ts"),
      'import { mkdirSync, writeFileSync } from "node:fs"\nmkdirSync("docs", { recursive: true })\nwriteFileSync("docs/ROADMAP.md", "# Roadmap\\n\\n<!-- generated -->\\n")\n',
    )
    const result = regenerateRoadmapDocs(root)
    expect(result).toMatchObject({ ok: true, ran: true })
    expect(readFileSync(path.join(root, "docs", "ROADMAP.md"), "utf8")).toContain("generated")
  })

  it("prefers the project's declared generator script", () => {
    const root = tmp()
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ scripts: { "roadmap:generate": "bun run scripts/gen.ts" } }),
    )
    writeFileSync(
      path.join(root, "scripts", "gen.ts"),
      'import { mkdirSync, writeFileSync } from "node:fs"\nmkdirSync("docs", { recursive: true })\nwriteFileSync("docs/ROADMAP.md", "<!-- from script -->\\n")\n',
    )
    const result = regenerateRoadmapDocs(root)
    expect(result).toMatchObject({ ok: true, ran: true })
    expect(readFileSync(path.join(root, "docs", "ROADMAP.md"), "utf8")).toContain("from script")
  })

  it("reports a failed generator without throwing", () => {
    const root = tmp()
    writeFileSync(path.join(root, "scripts", "generate-docs.ts"), 'console.error("boom")\nprocess.exit(1)\n')
    const result = regenerateRoadmapDocs(root)
    expect(result.ok).toBe(false)
    expect(result.ran).toBe(true)
    expect(result.error).toContain("boom")
  })

  it("is a no-op for a project without the conventional generator", () => {
    const root = tmp()
    expect(regenerateRoadmapDocs(root)).toEqual({ ok: true, ran: false })
  })
})
