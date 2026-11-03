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
    expect(view.balanced).toBe(true)
    // The invariant this whole view exists for.
    expect(view.doneTotal + view.running.length + view.queued.length + view.blocked.length).toBe(view.total)
  })

  it("keeps blocked in its own counted state and never drops unknown-status work", () => {
    const view = buildChecklist([
      { id: "A", status: "planned" },
      { id: "B", status: "blocked" },
      { id: "C", status: "mystery-status" },
      { id: "D", status: "abandoned" },
      { id: "E", status: "done" },
    ])

    // Blocked is pending work parked behind a blocker: it will not be picked
    // up next, so it is not queued. It still counts in `total`, which is what
    // keeps the arithmetic honest. Archived non-done history (`abandoned`) is
    // outside the plan and must not inflate the total — that was the ghost.
    expect(view.queued.map((item) => item.id)).toEqual(["A", "C"])
    expect(view.active.map((item) => item.id)).toEqual(["A", "C"])
    expect(view.blocked.map((item) => item.id)).toEqual(["B"])
    expect(view.blocked[0]?.status).toBe("blocked")
    expect(view.excluded).toBe(1)
    expect(view.total).toBe(4)
    expect(view.doneTotal).toBe(1)
    expect(view.done.map((item) => item.id)).toEqual(["E"])
    expect(view.balanced).toBe(true)
    expect(view.progress).toBe("1/4")
    expect(view.doneTotal + view.running.length + view.queued.length + view.blocked.length).toBe(view.total)
  })

  it("normalizes legacy backlog status instead of hiding it", () => {
    const view = buildChecklist([{ id: "A", status: "backlog" }])

    expect(view.active).toEqual([{ id: "A", status: "queued" }])
  })

  it("keeps the four state counts equal to the total for a mixed roadmap", () => {
    const view = buildChecklist(
      [
        { id: "done-1", status: "done" },
        { id: "done-2", status: "done" },
        { id: "run-row", status: "in_progress" },
        { id: "run-worktree", status: "planned" },
        { id: "run-stage", status: "planned" },
        { id: "queued-1", status: "planned" },
        { id: "queued-blocked", status: "blocked" },
        { id: "excluded-1", status: "abandoned" },
        { id: "excluded-2", status: "removed" },
        { id: "excluded-3", status: "cancelled" },
      ],
      { roadmap: true, stage: "run-stage" },
      [],
      ["run-worktree"],
    )

    const accounted =
      view.doneTotal + view.running.length + view.queued.length + view.blocked.length
    expect(view.total).toBe(7)
    expect(view.excluded).toBe(3)
    expect(accounted).toBe(view.total)
    expect(view.balanced).toBe(true)
    expect(view.running.map((item) => item.id)).toEqual(["run-row", "run-worktree", "run-stage"])
    expect(view.queued.map((item) => item.id)).toEqual(["queued-1"])
    expect(view.blocked.map((item) => item.id)).toEqual(["queued-blocked"])
    expect(view.progress).toBe("2/7")
  })

  it("surfaces malformed and duplicate entries instead of miscounting them", () => {
    const view = buildChecklist([
      { id: "", status: "planned" },
      {} as any,
      { id: "A", status: "planned" },
      { id: "A", status: "planned" },
    ])

    // Only the first A is plannable. The rest are rendered in the "Unknown"
    // section with a warning, and they are not counted twice.
    expect(view.total).toBe(1)
    expect(view.queued.map((item) => item.id)).toEqual(["A"])
    expect(view.invalid.length).toBe(3)
    expect(view.invalid.every((item) => item.unknown === true)).toBe(true)
    expect(view.invalid.map((item) => item.id)).toEqual(["#1", "#2", "A"])
    expect(view.balanced).toBe(true)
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

    expect(view.running).toEqual([])
    expect(view.blocked).toEqual([{ id: "B", status: "blocked" }])
    expect(view.stage).toBeUndefined()
  })

  it("shows every parallel worker as running, not only the single goal stage", () => {
    // Four workers in flight, one per worktree. The goal payload can name only
    // one stage, and the roadmap rows are still `planned` until each merge —
    // the worktree set is what must make all four visible.
    const view = buildChecklist(
      [
        { id: "b-52-cache", status: "planned" },
        { id: "b-53-store", status: "planned" },
        { id: "b-54-types", status: "planned" },
        { id: "b-55-docs", status: "planned" },
        { id: "b-56-next", status: "planned" },
        { id: "b-57-done", status: "done" },
      ],
      { roadmap: true, stage: "b-52-cache" },
      [],
      ["b-52-cache", "b-53-store", "b-54-types", "b-55-docs"],
    )

    expect(view.running.map((item) => item.id)).toEqual(["b-52-cache", "b-53-store", "b-54-types", "b-55-docs"])
    expect(view.running.every((item) => item.status === "in_progress")).toBe(true)
    expect(view.queued.map((item) => item.id)).toEqual(["b-56-next"])
    // Nothing is dropped: the two sections together are the whole pending set.
    expect(view.active.map((item) => item.id)).toEqual([
      "b-52-cache",
      "b-53-store",
      "b-54-types",
      "b-55-docs",
      "b-56-next",
    ])
    expect(view.done.map((item) => item.id)).toEqual(["b-57-done"])
    expect(view.progress).toBe("1/6")
    expect(view.balanced).toBe(true)
  })

  it("matches a worktree slug to a human-written roadmap id", () => {
    const view = buildChecklist(
      [{ id: "B-52 PWA cache", status: "planned" }],
      undefined,
      [],
      ["b-52-pwa-cache"],
    )

    expect(view.running.map((item) => item.id)).toEqual(["B-52 PWA cache"])
    expect(view.running[0]?.status).toBe("in_progress")
    expect(view.queued).toEqual([])
  })

  it("does not resurrect a done item through its leftover worktree", () => {
    const view = buildChecklist([{ id: "A", status: "done" }], undefined, [], ["a"])

    expect(view.running).toEqual([])
    expect(view.queued).toEqual([])
    expect(view.done.map((item) => item.id)).toEqual(["A"])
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

  it("reads task worktrees as running and ignores a crash remnant", () => {
    const root = tmpProject([
      { id: "b-52", title: "cache", status: "planned" },
      { id: "b-53", title: "store", status: "planned" },
    ])
    const worktrees = path.join(root, ".nocowboy", "worktrees")
    mkdirSync(path.join(worktrees, "b-52"), { recursive: true })
    writeFileSync(path.join(worktrees, "b-52", ".git"), "gitdir: /tmp/repo/.git/worktrees/b-52\n")
    // `mkdir` before a failed `git worktree add` leaves a directory with no
    // `.git` marker. It is not an active worker.
    mkdirSync(path.join(worktrees, "stale"), { recursive: true })

    const read = readRoadmapChecklist(root)
    expect(read.error).toBeUndefined()
    expect(read.checklist?.running.map((item) => item.id)).toEqual(["b-52"])
    expect(read.checklist?.queued.map((item) => item.id)).toEqual(["b-53"])
    expect(read.checklist?.active.map((item) => item.id)).toEqual(["b-52", "b-53"])
  })

  it("rejects an unknown feature instead of creating one", () => {
    const root = tmpProject([{ id: "A", status: "planned" }])
    const marked = markRoadmapItemDone(root, "missing")

    expect(marked.ok).toBe(false)
    expect(marked.error).toContain("missing")
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features.map((f: any) => f.id)).toEqual(["A"])
  })
})
