// ADR-030: a ticket is queued work, so a release that already shipped cannot
// still have one in the inbox.

import { afterEach, describe, expect, it } from "bun:test"
import { checkBacklogProvenance, renderBacklogProvenance } from "../../../../../scripts/backlog-provenance"
import { cleanupRoots, fixture } from "./backlog-provenance.fixture"

afterEach(cleanupRoots)

describe("released inbox gate", () => {
  it("rejects a ticket queued for a release that already shipped", () => {
    const file = "docs/backlog/1.27.8/leftover.md"
    const root = fixture({ versions: [{ tag: "v1.27.8", description: "shipped" }], files: [file] })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.inbox).toBe(1)
    expect(result.issues[0]!.message).toContain("is queued for v1.27.8")
    expect(result.issues[0]!.message).toContain("already shipped")
    expect(result.issues[0]!.message).toContain("docs/backlog/finished/1.27.8/")
    expect(renderBacklogProvenance(root, result)).toContain("already shipped")
  })

  it("accepts a ticket queued for a release newer than the authority", () => {
    const root = fixture({
      versions: [{ tag: "v1.27.8", description: "shipped" }],
      files: ["docs/backlog/1.28.0/next.md"],
    })
    expect(checkBacklogProvenance(root)).toEqual({ ok: true, checked: 0, working: 0, inbox: 1, issues: [] })
  })

  it("does not police the inbox when no release has been claimed", () => {
    const root = fixture({ versions: [{ tag: "v1.28.0" }], files: ["docs/backlog/1.27.8/any.md"] })
    expect(checkBacklogProvenance(root).ok).toBe(true)
  })
})
