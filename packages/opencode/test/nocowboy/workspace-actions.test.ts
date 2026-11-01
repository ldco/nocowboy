import { describe, expect, it } from "bun:test"
import {
  backlogGroupDirectories,
  computeWorkspaceActions,
  hasBacklogInbox,
  hasUnfinishedRoadmap,
} from "@/nocowboy/components/workspace-actions"

const roadmap = (statuses: string[]) => JSON.stringify({ features: statuses.map((status, i) => ({ id: `f${i}`, status })) })

describe("hasUnfinishedRoadmap", () => {
  it("is true while any feature is not terminal", () => {
    expect(hasUnfinishedRoadmap(roadmap(["planning"]))).toBe(true)
    expect(hasUnfinishedRoadmap(roadmap(["done", "blocked"]))).toBe(true)
  })

  it("is false when every feature is done or abandoned", () => {
    expect(hasUnfinishedRoadmap(roadmap(["done", "abandoned"]))).toBe(false)
  })

  it("is false for a missing, empty, or broken roadmap", () => {
    expect(hasUnfinishedRoadmap(undefined)).toBe(false)
    expect(hasUnfinishedRoadmap("")).toBe(false)
    expect(hasUnfinishedRoadmap("{not json")).toBe(false)
    expect(hasUnfinishedRoadmap("{}")).toBe(false)
    expect(hasUnfinishedRoadmap(JSON.stringify({ features: "nope" }))).toBe(false)
  })
})

describe("hasBacklogInbox", () => {
  it("counts idea files but not the README legend", () => {
    expect(hasBacklogInbox([{ name: "README.md", type: "file" }])).toBe(false)
    expect(
      hasBacklogInbox([
        { name: "README.md", type: "file" },
        { name: "idea.md", type: "file" },
      ]),
    ).toBe(true)
  })

  it("ignores folders and non-markdown files", () => {
    expect(
      hasBacklogInbox([
        { name: "working", type: "directory" },
        { name: "notes.txt", type: "file" },
      ]),
    ).toBe(false)
  })

  it("is false when the folder is missing", () => {
    expect(hasBacklogInbox(undefined)).toBe(false)
    expect(hasBacklogInbox([])).toBe(false)
  })
})

describe("backlogGroupDirectories", () => {
  it("returns release folders and skips the archives", () => {
    expect(
      backlogGroupDirectories([
        { name: "working", type: "directory", path: "docs/backlog/working" },
        { name: "finished", type: "directory", path: "docs/backlog/finished" },
        { name: "1.8.6", type: "directory", path: "docs/backlog/1.8.6" },
        { name: ".scratch", type: "directory", path: "docs/backlog/.scratch" },
        { name: "README.md", type: "file", path: "docs/backlog/README.md" },
      ]),
    ).toEqual(["docs/backlog/1.8.6"])
  })

  it("is empty for a missing listing", () => {
    expect(backlogGroupDirectories(undefined)).toEqual([])
    expect(backlogGroupDirectories([])).toEqual([])
  })
})

describe("hasBacklogInbox with release folders", () => {
  it("sees an idea that lives one level down", () => {
    // The toolbar merges the release-folder listing into the same flat list.
    expect(
      hasBacklogInbox([
        { name: "1.8.6", type: "directory" },
        { name: "dev-mode.md", type: "file" },
      ]),
    ).toBe(true)
  })
})

describe("computeWorkspaceActions", () => {
  it("exposes only the actions that can do something", () => {
    expect(
      computeWorkspaceActions({
        roadmap: roadmap(["done"]),
        backlog: [{ name: "README.md", type: "file" }],
        dirty: false,
      }),
    ).toEqual({ commit: false, importBacklog: false, finishRoadmap: false })

    expect(
      computeWorkspaceActions({
        roadmap: roadmap(["blocked"]),
        backlog: [{ name: "idea.md", type: "file" }],
        dirty: true,
      }),
    ).toEqual({ commit: true, importBacklog: true, finishRoadmap: true })
  })
})
