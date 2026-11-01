import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { generateRoadmap } from "../../../../scripts/generate-docs"
import type { RoadmapData } from "../../../../scripts/lib/roadmap-types"

/**
 * Regression: imported backlog ideas are full markdown documents. The renderer
 * used to prefix only the first line with `> `, so every `## AC` / `## Точки
 * кода` inside notes became a real document heading. One import turned the
 * roadmap from 5 sections into 51 and buried every version heading.
 */
describe("generateRoadmap notes rendering", () => {
  const data: RoadmapData = {
    versions: [{ tag: "v9.9.9", description: "test version" }],
    features: [
      {
        id: "imported",
        title: "Imported idea",
        status: "planned",
        notes: "Body line.\n\n## AC\n- a criterion\n\n## Точки кода\n- `a.ts`\n\nSource: docs/backlog/working/imported.md",
      },
    ],
  }

  it("keeps every notes line inside the feature's blockquote", () => {
    const out = generateRoadmap(data)
    const lines = out.split("\n")
    // The only real sections are the header + the unscheduled bucket.
    const headings = lines.filter((line) => /^#/.test(line))
    expect(headings).toEqual(["# NoCowboy — Roadmap", "## Unscheduled — imported from the backlog"])

    // Notes survive verbatim, quoted line by line.
    expect(out).toContain("  > Body line.")
    expect(out).toContain("  > ## AC")
    expect(out).toContain("  > - a criterion")
    expect(out).toContain("  > ## Точки кода")
    expect(out).toContain("  > - `a.ts`")
    expect(out).toContain("  > Source: docs/backlog/working/imported.md")
  })

  it("keeps the committed docs structurally intact", () => {
    const file = readFileSync(path.join(import.meta.dir, "../../../../docs/ROADMAP.md"), "utf-8")
    const headings = file.split("\n").filter((line) => line.startsWith("## "))
    // Version headings are the plan's backbone; imported notes must not add any.
    expect(headings.filter((h) => !h.startsWith("## v") && !h.startsWith("## Unscheduled"))).toEqual([])
  })
})
