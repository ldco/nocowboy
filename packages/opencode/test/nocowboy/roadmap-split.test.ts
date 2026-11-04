import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  archiveTerminalFeatures,
  IMPLEMENTED_ROADMAP_PATH,
  LEGACY_FINISHED_ROADMAP_PATH,
  readRoadmapPair,
} from "@/nocowboy/roadmap/archive"
import { loadRoadmapPair, selectVerification } from "../../../../scripts/lib/roadmap-types"

const roots: string[] = []

function tmpProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-roadmap-split-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs"), { recursive: true })
  return root
}

function writeJSON(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n")
}

function readJSON(file: string): any {
  return JSON.parse(readFileSync(file, "utf-8"))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const versions = [{ tag: "v1.0.0", description: "one" }]

describe("implemented archive", () => {
  it("archives terminal features into roadmap_implemented.json, not the legacy name", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions,
      features: [
        { id: "done-one", title: "Done", status: "done" },
        { id: "keep", title: "Keep", status: "blocked" },
      ],
    })

    const result = archiveTerminalFeatures(root)
    expect(result.ok).toBe(true)
    expect(result.moved).toBe(1)
    expect(existsSync(path.join(root, IMPLEMENTED_ROADMAP_PATH))).toBe(true)
    expect(existsSync(path.join(root, LEGACY_FINISHED_ROADMAP_PATH))).toBe(false)
    expect(readJSON(path.join(root, IMPLEMENTED_ROADMAP_PATH)).features.map((f: any) => f.id)).toEqual([
      "done-one",
    ])
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features.map((f: any) => f.id)).toEqual(["keep"])
  })

  it("migrates a legacy roadmap-finished.json into the implemented file and removes it", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions,
      features: [{ id: "new-done", title: "New", status: "done" }],
    })
    writeJSON(path.join(root, LEGACY_FINISHED_ROADMAP_PATH), {
      versions: [{ tag: "v0.9.0", description: "old" }],
      features: [{ id: "old-done", title: "Old", status: "done" }],
    })

    const result = archiveTerminalFeatures(root)
    expect(result.ok).toBe(true)
    expect(result.warnings.join("\n")).toContain("migrated")
    expect(existsSync(path.join(root, LEGACY_FINISHED_ROADMAP_PATH))).toBe(false)
    const implemented = readJSON(path.join(root, IMPLEMENTED_ROADMAP_PATH))
    expect(implemented.features.map((f: any) => f.id).sort()).toEqual(["new-done", "old-done"])
    expect(implemented.versions.map((v: any) => v.tag).sort()).toEqual(["v0.9.0", "v1.0.0"])
  })

  it("reads both archive names while a migration is half-finished", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), { versions, features: [] })
    writeJSON(path.join(root, IMPLEMENTED_ROADMAP_PATH), {
      versions: [],
      features: [{ id: "a", status: "done" }],
    })
    writeJSON(path.join(root, LEGACY_FINISHED_ROADMAP_PATH), {
      versions: [],
      features: [{ id: "b", status: "done" }],
    })

    const pair = readRoadmapPair(root)
    expect(pair.finished?.features?.map((f) => f.id).sort()).toEqual(["a", "b"])
  })
})

describe("verification scope", () => {
  const pair = {
    active: {
      versions,
      features: [
        {
          id: "reviewed",
          title: "Reviewed",
          status: "in_review",
          verify: [{ type: "test", path: "packages/opencode/test/a.test.ts" }],
        },
        { id: "planned", title: "Planned", status: "planned" },
      ],
    },
    finished: {
      versions,
      features: [
        {
          id: "implemented",
          title: "Implemented",
          status: "done",
          verify: [{ type: "test", path: "packages/opencode/test/b.test.ts" }],
        },
      ],
    },
    merged: undefined as any,
  }
  pair.merged = {
    versions,
    features: [...pair.active.features, ...pair.finished.features],
  }

  it("defaults to the active plan only", () => {
    const selection = selectVerification(pair as any)
    expect(selection.mode).toBe("active")
    expect(selection.features.map((f) => f.id)).toEqual(["reviewed"])
  })

  it("--all includes the implemented archive", () => {
    const selection = selectVerification(pair as any, { all: true })
    expect(selection.mode).toBe("all")
    expect(selection.features.map((f) => f.id).sort()).toEqual(["implemented", "reviewed"])
  })

  it("--changed audits intersecting directives across both files", () => {
    const selection = selectVerification(pair as any, {
      changed: ["packages/opencode/test/b.test.ts", "packages/opencode/src/unrelated.ts"],
    })
    expect(selection.mode).toBe("changed")
    expect(selection.targeted?.map((run) => run.feature.id)).toEqual(["implemented"])
    expect(selection.targeted?.[0].directives).toHaveLength(1)
  })

  it("loadRoadmapPair exposes the same merged view to scripts", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), pair.active)
    writeJSON(path.join(root, IMPLEMENTED_ROADMAP_PATH), pair.finished)
    const loaded = loadRoadmapPair(root)
    expect(loaded.merged.features.map((f) => f.id)).toEqual(["reviewed", "planned", "implemented"])
  })
})
