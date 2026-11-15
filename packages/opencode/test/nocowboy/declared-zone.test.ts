// The declared zone of a backlog ticket: a field, never a guess.
//
// PM4's doc-02 ticket declared nothing and still produced 35 "paths" from prose
// inline-code (including `.md`), which fabricated overlap and froze the pool.
// These tests pin the sources that count and the body that never does.

import { describe, expect, it } from "bun:test"
import { parseDeclaredZone } from "../../src/nocowboy/roadmap/declared-zone"

describe("parseDeclaredZone", () => {
  it("reads the files under a ## Точки кода section", () => {
    const ticket = [
      "# Ticket",
      "",
      "Context mentions `docs/roadmap.json` only in prose.",
      "",
      "## Точки кода",
      "",
      "- `packages/opencode/src/nocowboy/session/autopilot.ts` — selection",
      "- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts`",
      "",
      "## AC",
      "- `src/unrelated.ts` in the acceptance criteria",
    ].join("\n")

    expect(parseDeclaredZone(ticket)).toEqual([
      "packages/opencode/src/nocowboy/roadmap/merge-queue.ts",
      "packages/opencode/src/nocowboy/session/autopilot.ts",
    ])
  })

  it("prefers an explicit zone: line and drops wildcards", () => {
    const ticket = ["## Context", "zone: `src/a.ts`, `src/b/*.ts`, `/abs/path.ts`", "", "## Files", "- `src/other.ts`"].join("\n")
    expect(parseDeclaredZone(ticket)).toEqual(["src/a.ts"])
  })

  it("reads an inline related_files list from the YAML frontmatter", () => {
    const ticket = ["---", "related_files: [src/a.ts, \"packages/x/b.ts\"]", "title: demo", "---", "", "# Ticket", "", "Prose mentions `src/ignored.ts`."].join("\n")
    expect(parseDeclaredZone(ticket)).toEqual(["packages/x/b.ts", "src/a.ts"])
  })

  it("reads a block related_files list and stops at the next key", () => {
    const ticket = ["---", "related_files:", "  - src/a.ts", "  - src/b.ts", "status: draft", "  - src/not-a-zone.ts", "---"].join("\n")
    expect(parseDeclaredZone(ticket)).toEqual(["src/a.ts", "src/b.ts"])
  })

  it("never treats the body as a declaration", () => {
    const ticket = ["# Ticket", "", "See `src/a.ts` and `packages/x/y.ts`.", "", "related_files:", "  - src/b.ts"].join("\n")
    expect(parseDeclaredZone(ticket)).toEqual([])
  })

  it("merges section and frontmatter, but an explicit zone line still wins", () => {
    const withSection = ["---", "related_files: [src/front.ts]", "---", "", "## Точки кода", "", "- `src/section.ts`"].join("\n")
    expect(parseDeclaredZone(withSection)).toEqual(["src/front.ts", "src/section.ts"])
    const explicit = ["---", "related_files: [src/front.ts]", "---", "", "zone: `src/only.ts`", "", "## Точки кода", "", "- `src/section.ts`"].join("\n")
    expect(parseDeclaredZone(explicit)).toEqual(["src/only.ts"])
  })
})
