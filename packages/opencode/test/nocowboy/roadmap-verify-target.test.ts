import { describe, expect, it } from "bun:test"
import {
  targetedDirectives,
  validateRoadmap,
  mergeRoadmapData,
  type Feature,
  type RoadmapData,
} from "../../../../scripts/lib/roadmap-types"

function feat(id: string, status: string, verify: Feature["verify"]): Feature {
  return { id, title: id, status, verify }
}

describe("targetedDirectives (level-A scope)", () => {
  it("selects only done features whose file/grep/test paths intersect the changed files", () => {
    const features = [
      feat("a", "done", [
        { type: "file", path: "packages/opencode/src/a.ts" },
        { type: "test", path: "packages/opencode/test/a.test.ts" },
      ]),
      feat("b", "done", [{ type: "file", path: "packages/opencode/src/b.ts" }]),
      feat("c", "done", [{ type: "grep", path: "packages/opencode/src/dir", pattern: "X" }]),
      feat("planned", "planned", [{ type: "file", path: "packages/opencode/src/a.ts" }]),
    ]

    const runs = targetedDirectives(["packages/opencode/src/a.ts", "packages/opencode/test/a.test.ts"], features)
    expect(runs.map((r) => r.feature.id)).toEqual(["a"])
    expect(runs[0]!.directives.map((d) => d.type)).toEqual(["file", "test"])
  })

  it("excludes unmappable types even when the feature intersects", () => {
    const features = [
      feat("a", "done", [
        { type: "file", path: "packages/opencode/src/a.ts" },
        { type: "typecheck" },
        { type: "cmd", command: "bun run test" },
        { type: "overseer" },
      ]),
    ]
    const runs = targetedDirectives(["packages/opencode/src/a.ts"], features)
    expect(runs[0]!.directives.map((d) => d.type)).toEqual(["file"])
  })

  it("matches a changed file inside a grep directory and a parent dir of a verify path", () => {
    const features = [
      feat("g", "done", [{ type: "grep", path: "packages/opencode/src", pattern: "X" }]),
      feat("f", "done", [{ type: "file", path: "packages/opencode/src/x/y.ts" }]),
    ]
    expect(targetedDirectives(["packages/opencode/src/x/y.ts"], features).map((r) => r.feature.id)).toEqual(["g", "f"])
  })

  it("returns nothing when no file intersects or nothing is done", () => {
    const features = [feat("a", "done", [{ type: "file", path: "packages/opencode/src/a.ts" }])]
    expect(targetedDirectives(["packages/opencode/src/other.ts"], features)).toEqual([])
  })
})
describe("roadmap status + depends_on validation", () => {
  it("normalizes legacy backlog status to planned on merge", () => {
    const data = mergeRoadmapData({
      versions: [{ tag: "v1", description: "x" }],
      features: [{ id: "a", title: "a", status: "backlog" }],
    })
    expect(data.features[0]!.status).toBe("planned")
  })

  it("flags a depends_on that references a feature absent from the roadmap", () => {
    const errors = validateRoadmap({
      versions: [{ tag: "v1", description: "x" }],
      features: [{ id: "a", title: "a", status: "planned", depends_on: ["b-43"] }],
    } as RoadmapData)
    expect(errors.some((e) => e.includes('references unknown feature "b-43"'))).toBe(true)
  })

  it("rejects a tool-written release placeholder as prose", () => {
    const errors = validateRoadmap({
      versions: [
        { tag: "v1", description: "Imported from the backlog" },
        { tag: "v2" },
        { tag: "v3", description: "Real release prose" },
      ],
      features: [{ id: "a", title: "a", status: "done" }],
    } as RoadmapData)
    expect(errors.some((e) => e.includes("tool placeholder"))).toBe(true)
    expect(errors.filter((e) => e.includes("tool placeholder"))).toHaveLength(1)
  })

  it("accepts depends_on that references an existing feature", () => {
    const errors = validateRoadmap({
      versions: [{ tag: "v1", description: "x" }],
      features: [
        { id: "a", title: "a", status: "done" },
        { id: "b", title: "b", status: "planned", depends_on: ["a"] },
      ],
    } as RoadmapData)
    expect(errors).toEqual([])
  })
})
