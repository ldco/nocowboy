// ADR-031 D5: `notes` is a trail, not an archive. PM4's finished file carried
// 912 KB of it; the detailed evidence already lives in the remediation record,
// the merge artifact and the audit report.

import { describe, expect, it } from "bun:test"
import { appendNote, boundedNotes, NOTES_LIMIT } from "../../../src/nocowboy/roadmap/notes"

describe("appendNote", () => {
  it("writes the first note on an empty row", () => {
    const feature: { notes?: string } = {}
    appendNote(feature, "merged at T1")
    expect(feature.notes).toBe("merged at T1")
  })

  it("appends newest last, one line each", () => {
    const feature: { notes?: string } = { notes: "first" }
    appendNote(feature, "second")
    expect(feature.notes).toBe("first\nsecond")
  })

  it("ignores a non-row instead of throwing", () => {
    expect(() => appendNote(undefined, "x")).not.toThrow()
    expect(() => appendNote("row", "x")).not.toThrow()
  })
})

describe("boundedNotes", () => {
  it("keeps a short trail untouched", () => {
    expect(boundedNotes("a\nb")).toBe("a\nb")
  })

  it("keeps the newest notes at a line boundary and says how much was dropped", () => {
    const body = Array.from({ length: 200 }, (_, index) => `note ${index} ${"x".repeat(20)}`).join("\n")
    const bounded = boundedNotes(body)

    expect(bounded.length).toBeLessThanOrEqual(NOTES_LIMIT + 80)
    expect(bounded).toStartWith("… (earlier notes truncated: ")
    expect(bounded).toContain("note 199 ")
    expect(bounded).not.toContain("note 0 ")
  })

  it("stays bounded across repeated appends instead of growing with the marker", () => {
    const feature: { notes?: string } = {}
    for (let index = 0; index < 500; index += 1) appendNote(feature, `note ${index} ${"y".repeat(20)}`)

    const notes = feature.notes ?? ""
    expect(notes).toStartWith("… (earlier notes truncated: ")
    const bounded = boundedNotes(notes)
    expect(bounded).toBe(notes)
    expect(bounded.length).toBeLessThan(NOTES_LIMIT + 100)
    expect(bounded.match(/earlier notes truncated/g)).toHaveLength(1)
  })
})
