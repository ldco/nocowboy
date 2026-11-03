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
  it("keeps pending work visible and moves done into the collapsed block", () => {
    const view = buildChecklist([
      { id: "R01", status: "planned" },
      { id: "R02", status: "in_progress" },
      { id: "R03", status: "done" },
      { id: "R04", status: "done" },
    ])

    expect(view.active.map((item) => item.id)).toEqual(["R01", "R02"])
    expect(view.done.map((item) => item.id)).toEqual(["R03", "R04"])
    expect(view.doneCount).toBe(2)
    expect(view.doneTotal).toBe(2)
    expect(view.hiddenDone).toBe(0)
    expect(view.progress).toBe("2/4")
    expect(view.percent).toBe(50)
  })

  it("keeps blocked out of active and never drops unknown-status work", () => {
    const view = buildChecklist([
      { id: "A", status: "planned" },
      { id: "B", status: "blocked" },
      { id: "C", status: "mystery-status" },
      { id: "D", status: "abandoned" },
      { id: "E", status: "done" },
    ])

    // The header counts every feature; the list must show every non-terminal
    // one, otherwise "249/269" is followed by a list that hides the 20.
    // Blocked is pending work, but it is not active work: the run cannot pick
    // it up until the blocker is cleared.
    expect(view.active.map((item) => item.id)).toEqual(["A", "C"])
    expect(view.blocked.map((item) => item.id)).toEqual(["B"])
    expect(view.blocked[0]?.status).toBe("blocked")
    expect(view.total).toBe(5)
    expect(view.doneTotal).toBe(1)
    expect(view.done.map((item) => item.id)).toEqual(["E"])
  })

  it("normalizes legacy backlog status instead of hiding it", () => {
    const view = buildChecklist([{ id: "A", status: "backlog" }])

    expect(view.active).toEqual([{ id: "A", status: "planned" }])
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

  it("does not pretend a blocked item became the running stage", () => {
    const view = buildChecklist([{ id: "B", status: "blocked" }], {
      roadmap: true,
      stage: "B",
    })

    expect(view.active).toEqual([])
    expect(view.blocked).toEqual([{ id: "B", status: "blocked" }])
    expect(view.stage).toBeUndefined()
  })

  it("hide removes completed rows only and never pending work", () => {
    const hidden = addHidden(addHidden([], "R01"), "R03")
    const view = buildChecklist(
      [
        { id: "R01", status: "planned" },
        { id: "R02", status: "planned" },
        { id: "R03", status: "done" },
        { id: "R04", status: "done" },
      ],
      undefined,
      hidden,
    )

    expect(view.active.map((item) => item.id)).toEqual(["R01", "R02"])
    expect(view.done.map((item) => item.id)).toEqual(["R04"])
    expect(view.doneCount).toBe(1)
    expect(view.doneTotal).toBe(2)
    expect(view.hiddenDone).toBe(1)
    expect(view.total).toBe(4)
    expect(view.progress).toBe("2/4")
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
    expect(after.checklist?.doneCount).toBe(1)
    expect(after.checklist?.doneTotal).toBe(1)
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
