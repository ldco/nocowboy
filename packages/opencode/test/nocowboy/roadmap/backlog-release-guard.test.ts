// The inbox-vs-authority guard (ADR-030): pure version rules and the one
// finding a shipped-release ticket produces.

import { describe, expect, it } from "bun:test"
import {
  isReleasedVersion,
  releaseAuthority,
  releasedTicketIssue,
} from "@/nocowboy/roadmap/backlog-release-guard"

describe("releaseAuthority", () => {
  it("takes the last described tag and ignores a tag-only release", () => {
    expect(
      releaseAuthority([
        { tag: "v1.27.7", description: "a" },
        { tag: "v1.27.8", description: "b" },
      ]),
    ).toBe("v1.27.8")
    expect(releaseAuthority([{ tag: "v1.27.7", description: "a" }, { tag: "v1.28.0" }])).toBe("v1.27.7")
    expect(releaseAuthority([{ tag: "v1.27.8", description: "   " }])).toBeUndefined()
    expect(releaseAuthority([])).toBeUndefined()
    expect(releaseAuthority(undefined)).toBeUndefined()
  })
})

describe("isReleasedVersion", () => {
  it("counts a version at or below the authority as shipped", () => {
    expect(isReleasedVersion("v1.27.8", "v1.27.8")).toBe(true)
    expect(isReleasedVersion("1.27.8", "v1.27.8")).toBe(true)
    expect(isReleasedVersion("v1.27.7", "v1.27.8")).toBe(true)
    expect(isReleasedVersion("v1.28.0", "v1.27.8")).toBe(false)
    expect(isReleasedVersion("v1.27.8", undefined)).toBe(false)
    expect(isReleasedVersion(undefined, "v1.27.8")).toBe(false)
  })
})

describe("releasedTicketIssue", () => {
  it("names the archive for a shipped release and stays quiet for future work", () => {
    const shipped = releasedTicketIssue("docs/backlog/1.27.8/x.md", "v1.27.8")
    expect(shipped).toContain("is queued for v1.27.8")
    expect(shipped).toContain("already shipped")
    expect(shipped).toContain("docs/backlog/finished/1.27.8/")
    expect(releasedTicketIssue("docs/backlog/1.28.0/x.md", "v1.27.8")).toBeUndefined()
    expect(releasedTicketIssue("docs/backlog/root.md", "v1.27.8")).toBeUndefined()
    expect(releasedTicketIssue("docs/backlog/1.27.8/x.md", undefined)).toBeUndefined()
    expect(releasedTicketIssue("docs/backlog/ideas/x.md", "v1.27.8")).toBeUndefined()
  })
})
