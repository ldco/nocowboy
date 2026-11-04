import { describe, expect, it } from "bun:test"
import {
  autoBacklogScope,
  backlogGroupDirectories,
  backlogImportChoices,
  buildBacklogListing,
  choiceScope,
  computeWorkspaceActions,
  hasBacklogInbox,
  hasTerminalFeatures,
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

describe("hasTerminalFeatures", () => {
  it("is true only when something is already done or abandoned", () => {
    expect(hasTerminalFeatures(roadmap(["done"]))).toBe(true)
    expect(hasTerminalFeatures(roadmap(["done", "planning"]))).toBe(true)
    expect(hasTerminalFeatures(roadmap(["planning", "blocked"]))).toBe(false)
    expect(hasTerminalFeatures(undefined)).toBe(false)
    expect(hasTerminalFeatures("{not json")).toBe(false)
  })

  it("keeps the finish-roadmap button available for a legacy done-only roadmap", () => {
    const actions = computeWorkspaceActions({ roadmap: roadmap(["done"]), backlog: [], dirty: false })
    expect(actions.finishRoadmap).toBe(true)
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
    // A done-only roadmap still offers the button: /roadmap archives the
    // finished work into docs/roadmap_implemented.json before answering.
    ).toEqual({ commit: false, importBacklog: false, finishRoadmap: true })

    expect(
      computeWorkspaceActions({
        roadmap: roadmap(["blocked"]),
        backlog: [{ name: "idea.md", type: "file" }],
        dirty: true,
      }),
    ).toEqual({ commit: true, importBacklog: true, finishRoadmap: true })
  })
})

describe("backlog import listing and choices", () => {
  const top = [
    { name: "README.md", type: "file", path: "docs/backlog/README.md" },
    { name: "loose.md", type: "file", path: "docs/backlog/loose.md" },
    { name: "1.12.0", type: "directory", path: "docs/backlog/1.12.0" },
    { name: "1.13.0", type: "directory", path: "docs/backlog/1.13.0" },
    { name: "notes", type: "directory", path: "docs/backlog/notes" },
    { name: "working", type: "directory", path: "docs/backlog/working" },
  ]
  const groups = [
    {
      path: "docs/backlog/1.12.0",
      nodes: [
        { name: "a.md", type: "file", path: "docs/backlog/1.12.0/a.md" },
        { name: "README.md", type: "file", path: "docs/backlog/1.12.0/README.md" },
      ],
    },
    { path: "docs/backlog/1.13.0", nodes: [{ name: "b.md", type: "file", path: "docs/backlog/1.13.0/b.md" }] },
    { path: "docs/backlog/notes", nodes: [{ name: "scratch.md", type: "file", path: "docs/backlog/notes/scratch.md" }] },
  ]

  it("offers the loose files and each release folder, never scratch folders", () => {
    const listing = buildBacklogListing(top, groups)
    expect(listing).toEqual({
      files: ["loose.md"],
      directories: [
        { name: "1.12.0", files: ["a.md"] },
        { name: "1.13.0", files: ["b.md"] },
      ],
    })

    expect(backlogImportChoices(listing)).toEqual([
      { kind: "all", files: 1, folders: 2 },
      { kind: "files", files: 1 },
      { kind: "dir", name: "1.12.0", files: 1 },
      { kind: "dir", name: "1.13.0", files: 1 },
    ])
  })

  it("skips the dialog when there is exactly one importable unit", () => {
    expect(autoBacklogScope({ files: ["loose.md"], directories: [] })).toEqual({ kind: "files" })
    expect(autoBacklogScope({ files: [], directories: [{ name: "1.12.0", files: ["a.md"] }] })).toEqual({
      kind: "dir",
      name: "1.12.0",
    })
    expect(
      autoBacklogScope({ files: ["loose.md"], directories: [{ name: "1.12.0", files: ["a.md"] }] }),
    ).toBeUndefined()
  })

  it("maps dialog choices to the scope the server parses", () => {
    expect(choiceScope({ kind: "all", files: 3, folders: 2 })).toEqual({ kind: "all" })
    expect(choiceScope({ kind: "files", files: 1 })).toEqual({ kind: "files" })
    expect(choiceScope({ kind: "dir", name: "1.12.0", files: 2 })).toEqual({ kind: "dir", name: "1.12.0" })
  })
})
