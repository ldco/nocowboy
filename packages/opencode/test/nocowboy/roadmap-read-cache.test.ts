// The roadmap is re-read on a timer by every surface that renders it. Parsing
// the active file and the finished archive produced ~0.8 MB of garbage per tick
// on files that had not changed for hours; the anonymous arena grew to the
// memory watcher's kill threshold and the process restarted mid-run
// (docs/analysis/roadmap-repoll-memory-2026-11.md). The cache makes an unchanged
// read cost one `stat`, and these tests pin both halves of that contract:
// unchanged → the same parsed tree, changed → a fresh one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { readRoadmapMerged, readRoadmapPair, resetRoadmapReadCache } from "@/nocowboy/roadmap/archive"
import {
  readRoadmapChecklist,
  resetRoadmapChecklistCache,
} from "@/nocowboy/plugins/roadmap-checklist-source"

const roots: string[] = []

function project(features: unknown[]): string {
  const root = mkdtempSync(path.join(tmpdir(), "nocowboy-read-cache-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }, null, 2) + "\n",
  )
  return root
}

function roadmapOf(root: string) {
  return path.join(root, "docs", "roadmap.json")
}

beforeEach(() => {
  resetRoadmapReadCache()
  resetRoadmapChecklistCache()
})

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  resetRoadmapReadCache()
  resetRoadmapChecklistCache()
})

describe("roadmap read cache", () => {
  test("an unchanged file is parsed once and the same tree is served again", () => {
    const root = project([{ id: "a", title: "A", status: "planned" }])
    const first = readRoadmapPair(root)
    const second = readRoadmapPair(root)
    expect(first.error).toBeUndefined()
    expect(second.error).toBeUndefined()
    expect(second.active).toBe(first.active)
  })

  test("a hundred unchanged ticks cost no further parses", () => {
    const root = project([{ id: "a", title: "A", status: "planned" }])
    const first = readRoadmapMerged(root)
    expect(first.error).toBeUndefined()
    const seen = new Set<unknown>()
    for (let i = 0; i < 120; i++) {
      const read = readRoadmapMerged(root)
      expect(read.error).toBeUndefined()
      seen.add(read.data?.features?.[0])
    }
    // One feature object identity across 120 reads = one parse.
    expect(seen.size).toBe(1)
  })

  test("rewriting the file invalidates the cache and returns the new content", () => {
    const root = project([{ id: "a", title: "A", status: "planned" }])
    const first = readRoadmapPair(root)
    writeFileSync(
      roadmapOf(root),
      JSON.stringify({ versions: [{ tag: "v1.0.0" }], features: [{ id: "b", title: "B", status: "done" }] }, null, 2) + "\n",
    )
    const second = readRoadmapPair(root)
    expect(second.active).not.toBe(first.active)
    expect(second.active?.features?.map((feature) => feature.id)).toEqual(["b"])
  })

  test("a same-size rewrite with a new mtime invalidates the cache", () => {
    const root = project([{ id: "a", title: "AAAA", status: "planned" }])
    const first = readRoadmapPair(root)
    const before = first.active?.features?.[0]?.title
    // Byte-identical size, different content, explicitly newer mtime: a
    // size-only key would serve the stale tree here.
    writeFileSync(roadmapOf(root), JSON.stringify({ versions: [{ tag: "v1.0.0" }], features: [{ id: "a", title: "BBBB", status: "planned" }] }, null, 2) + "\n")
    const future = new Date(Date.now() + 5_000)
    utimesSync(roadmapOf(root), future, future)
    const second = readRoadmapPair(root)
    expect(second.active).not.toBe(first.active)
    expect(second.active?.features?.[0]?.title).not.toBe(before)
  })

  test("a broken file is not cached: fixing it returns data", () => {
    const root = project([])
    writeFileSync(roadmapOf(root), "{ not json\n")
    const broken = readRoadmapPair(root)
    expect(broken.error).toBeDefined()
    writeFileSync(roadmapOf(root), JSON.stringify({ versions: [], features: [] }, null, 2) + "\n")
    const fixed = readRoadmapPair(root)
    expect(fixed.error).toBeUndefined()
    expect(fixed.active?.features).toEqual([])
  })

  test("resetRoadmapReadCache forces the next read to parse again", () => {
    const root = project([{ id: "a", title: "A", status: "planned" }])
    const first = readRoadmapPair(root)
    resetRoadmapReadCache()
    const second = readRoadmapPair(root)
    expect(second.active).not.toBe(first.active)
    expect(second.active?.features).toEqual(first.active?.features as never)
  })
})

describe("checklist view cache", () => {
  const features = [
    { id: "a", title: "A", status: "planned" },
    { id: "b", title: "B", status: "done" },
  ]

  test("unchanged files and inputs return the same view object", () => {
    const root = project(features)
    const first = readRoadmapChecklist(root, undefined, [], [])
    const second = readRoadmapChecklist(root, undefined, [], [])
    expect(first.error).toBeUndefined()
    expect(second.checklist).toBe(first.checklist)
  })

  test("a hundred identical ticks build the view once", () => {
    const root = project(features)
    const first = readRoadmapChecklist(root, undefined, [], [])
    const seen = new Set<unknown>()
    for (let i = 0; i < 120; i++) seen.add(readRoadmapChecklist(root, undefined, [], []).checklist)
    expect(seen.size).toBe(1)
    expect(seen.has(first.checklist)).toBe(true)
  })

  test("the goal overlay and the working sets are part of the key", () => {
    const root = project(features)
    const base = readRoadmapChecklist(root, undefined, [], [])
    const withGoal = readRoadmapChecklist(root, { roadmap: true, stage: "a" }, [], [])
    const withHidden = readRoadmapChecklist(root, undefined, ["b"], [])
    const withRunning = readRoadmapChecklist(root, undefined, [], ["a"])
    expect(withGoal.checklist).not.toBe(base.checklist)
    expect(withHidden.checklist).not.toBe(base.checklist)
    expect(withRunning.checklist).not.toBe(base.checklist)
    // An equal-but-new array is a cache hit: the key is its content.
    expect(readRoadmapChecklist(root, undefined, [], []).checklist).toBe(base.checklist)
  })

  test("a written roadmap rebuilds the view", () => {
    const root = project(features)
    const first = readRoadmapChecklist(root, undefined, [], [])
    writeFileSync(
      roadmapOf(root),
      JSON.stringify({ versions: [{ tag: "v1.0.0" }], features: [{ id: "c", title: "C", status: "planned" }] }, null, 2) + "\n",
    )
    const second = readRoadmapChecklist(root, undefined, [], [])
    expect(second.checklist).not.toBe(first.checklist)
    expect(second.checklist?.active.map((item) => item.id)).toEqual(["c"])
  })

  test("an error is not cached, so a fixed file recovers", () => {
    const root = project(features)
    writeFileSync(roadmapOf(root), "{ broken\n")
    const broken = readRoadmapChecklist(root, undefined, [], [])
    expect(broken.error).toBeDefined()
    writeFileSync(roadmapOf(root), JSON.stringify({ versions: [], features: [] }, null, 2) + "\n")
    const fixed = readRoadmapChecklist(root, undefined, [], [])
    expect(fixed.error).toBeUndefined()
    expect(fixed.checklist?.total).toBe(0)
  })

  test("resetRoadmapChecklistCache forces a rebuild", () => {
    const root = project(features)
    const first = readRoadmapChecklist(root, undefined, [], [])
    resetRoadmapChecklistCache()
    const second = readRoadmapChecklist(root, undefined, [], [])
    expect(second.checklist).not.toBe(first.checklist)
    expect(second.checklist?.total).toBe(first.checklist?.total)
  })
})
