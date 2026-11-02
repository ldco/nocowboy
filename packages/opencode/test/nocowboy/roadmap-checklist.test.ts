import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  addHidden,
  buildChecklist,
  type RoadmapGoalOverlay,
} from "@/nocowboy/plugins/roadmap-checklist-model"
import {
  markRoadmapItemDone,
  readRoadmapChecklist,
} from "@/nocowboy/plugins/roadmap-checklist-source"

const roots: string[] = []

function tmpProject(features: unknown[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-checklist-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog", "working"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }, null, 2) + "\n",
  )
  return root
}

function readJSON(file: string): any {
  return JSON.parse(readFileSync(file, "utf-8"))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("buildChecklist", () => {
  it("keeps planned/in_progress active and moves done into the collapsed block", () => {
    const view = buildChecklist([
      { id: "R01", status: "planned" },
      { id: "R02", status: "in_progress" },
      { id: "R03", status: "done" },
      { id: "R04", status: "done" },
    ])

    expect(view.active.map((item) => item.id)).toEqual(["R01", "R02"])
    expect(view.done.map((item) => item.id)).toEqual(["R03", "R04"])
    expect(view.doneCount).toBe(2)
    expect(view.doneLabel).toBe("✓ done 2")
    expect(view.progress).toBe("2/4")
  })

  it("does not claim blocked/abandoned as active or done", () => {
    const view = buildChecklist([
      { id: "A", status: "planned" },
      { id: "B", status: "blocked" },
      { id: "C", status: "abandoned" },
    ])

    expect(view.active.map((item) => item.id)).toEqual(["A"])
    expect(view.done).toEqual([])
    expect(view.doneTotal).toBe(0)
    expect(view.total).toBe(3)
  })

  it("lets the goal overlay mark the current stage but never resurrect done items", () => {
    const stale: RoadmapGoalOverlay = {
      roadmap: true,
      stage: "A",
      items: [
        { id: "A", status: "in_progress" },
        { id: "Z", status: "pending" },
      ],
    }
    const view = buildChecklist(
      [
        { id: "A", status: "done" },
        { id: "B", status: "planned" },
      ],
      stale,
    )

    expect(view.active.map((item) => item.id)).toEqual(["B"])
    expect(view.done.map((item) => item.id)).toEqual(["A"])
    expect(view.active.some((item) => item.id === "Z")).toBe(false)
    expect(view.stage).toBeUndefined()
  })

  it("uses the overlay only to elevate a planned item to the running stage", () => {
    const view = buildChecklist([{ id: "B", status: "planned" }], {
      roadmap: true,
      stage: "B",
      items: [{ id: "B", status: "in_progress" }],
    })

    expect(view.active).toEqual([{ id: "B", status: "in_progress" }])
    expect(view.stage).toBe("B")
  })

  it("removes hidden items from the view without changing progress", () => {
    const hidden = addHidden(addHidden([], "R02"), "R02")
    const view = buildChecklist(
      [
        { id: "R01", status: "planned" },
        { id: "R02", status: "planned" },
        { id: "R03", status: "done" },
      ],
      undefined,
      hidden,
    )

    expect(view.active.map((item) => item.id)).toEqual(["R01"])
    expect(view.total).toBe(3)
    expect(view.progress).toBe("1/3")
  })
})

describe("roadmap checklist source", () => {
  it("marks an item done through the terminal -> archive path", () => {
    const root = tmpProject([
      { id: "A", title: "A", status: "planned" },
      { id: "B", title: "B", status: "planned" },
    ])

    const marked = markRoadmapItemDone(root, "A")
    expect(marked.ok).toBe(true)
    expect(marked.archived?.moved).toBe(1)

    const active = readJSON(path.join(root, "docs", "roadmap.json"))
    expect(active.features.map((feature: any) => feature.id)).toEqual(["B"])

    const finished = readJSON(path.join(root, "docs", "roadmap-finished.json"))
    expect(finished.features.map((feature: any) => feature.id)).toEqual(["A"])
    expect(finished.features[0].status).toBe("done")
  })

  it("refreshes after completion instead of sticking to the stale goal payload", () => {
    const root = tmpProject([
      { id: "A", title: "A", status: "planned" },
      { id: "B", title: "B", status: "planned" },
    ])
    // The goal payload still says A is the running item. It must not win over
    // the roadmap once A is terminal.
    const stale: RoadmapGoalOverlay = {
      roadmap: true,
      stage: "A",
      items: [
        { id: "A", status: "in_progress" },
        { id: "B", status: "pending" },
      ],
    }

    const before = readRoadmapChecklist(root, stale)
    expect(before.error).toBeUndefined()
    expect(before.checklist?.active.map((item) => item.id)).toEqual(["A", "B"])
    expect(before.checklist?.stage).toBe("A")

    expect(markRoadmapItemDone(root, "A").ok).toBe(true)

    const after = readRoadmapChecklist(root, stale)
    expect(after.error).toBeUndefined()
    expect(after.checklist?.active.map((item) => item.id)).toEqual(["B"])
    expect(after.checklist?.done.map((item) => item.id)).toEqual(["A"])
    expect(after.checklist?.doneLabel).toBe("✓ done 1")
    expect(after.checklist?.stage).toBeUndefined()
  })

  it("rejects an unknown feature instead of creating one", () => {
    const root = tmpProject([{ id: "A", status: "planned" }])
    const marked = markRoadmapItemDone(root, "missing")

    expect(marked.ok).toBe(false)
    expect(marked.error).toContain("missing")
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features.map((f: any) => f.id)).toEqual(["A"])
  })
})
