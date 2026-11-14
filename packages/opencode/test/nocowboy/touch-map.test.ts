import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  buildTouchMap,
  importNeighbors,
  interactionSurface,
  parseDeclaredZone,
  parseTouchMap,
  readDeclaredZone,
  readTouchMapState,
  serializeTouchMap,
  TOUCH_MAP_STATE_PATH,
  writeTouchMapState,
} from "@/nocowboy/roadmap/touch-map"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { finishQueue, start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import { writeReviewSection, worktreeTree } from "@/nocowboy/roadmap/merge-artifact"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("touch map overlap reasons", () => {
  it("keeps disjoint items at full width W in one window", () => {
    const map = buildTouchMap({
      width: 3,
      items: [
        { id: "a", changed: ["src/a.ts"] },
        { id: "b", changed: ["src/b.ts"] },
        { id: "c", changed: ["src/c.ts"] },
      ],
    })

    expect(map.windows).toEqual([["a", "b", "c"]])
    expect(map.pairs.map((pair) => pair.reason)).toEqual(["no overlap", "no overlap", "no overlap"])
    expect(interactionSurface(map).overlaps).toEqual([])
  })

  it("serializes two items that share a changed file and records the file", () => {
    const map = buildTouchMap({
      width: 3,
      items: [
        { id: "a", changed: ["src/shared.ts", "src/only-a.ts"] },
        { id: "b", changed: ["src/shared.ts", "src/only-b.ts"] },
        { id: "c", changed: ["src/disjoint.ts"] },
      ],
    })

    expect(map.windows).toEqual([["a", "c"], ["b"]])
    const overlap = map.pairs.find((pair) => pair.a === "a" && pair.b === "b")
    expect(overlap?.reason).toBe("shared file")
    expect(overlap?.files).toEqual(["src/shared.ts"])
    // The disjoint pair is still recorded, with its explicit reason.
    expect(map.pairs.find((pair) => pair.a === "a" && pair.b === "c")?.reason).toBe("no overlap")
  })

  it("catches a one-hop graph neighbour exactly like a direct overlap", () => {
    const neighbors = {
      "src/base.ts": ["src/user.ts"],
      "src/user.ts": ["src/base.ts"],
    }
    const map = buildTouchMap({
      width: 2,
      neighbors,
      items: [
        { id: "a", changed: ["src/base.ts"] },
        { id: "b", changed: ["src/user.ts"] },
      ],
    })

    expect(map.windows).toEqual([["a"], ["b"]])
    const overlap = map.pairs[0]
    expect(overlap?.reason).toBe("shared neighbor")
    expect(overlap?.files).toEqual(["src/base.ts", "src/user.ts"])
  })

  it("records a declared dependency even when the zones are disjoint", () => {
    const map = buildTouchMap({
      width: 4,
      items: [
        { id: "a", changed: ["src/a.ts"], dependsOn: ["b"] },
        { id: "b", changed: ["src/b.ts"] },
      ],
    })

    expect(map.windows).toEqual([["a"], ["b"]])
    expect(map.pairs[0]).toEqual({ a: "a", b: "b", reason: "declared dependency", files: [] })
  })

  it("matches a declared subsystem directory against a changed file", () => {
    const map = buildTouchMap({
      width: 2,
      items: [
        { id: "a", declared: ["packages/opencode/src/nocowboy/roadmap/"] },
        { id: "b", changed: ["packages/opencode/src/nocowboy/roadmap/merge-queue.ts"] },
      ],
    })

    expect(map.pairs[0]?.reason).toBe("shared file")
    expect(map.pairs[0]?.files).toEqual(["packages/opencode/src/nocowboy/roadmap/merge-queue.ts"])
  })

  it("prefers the direct file hit over a shared neighbour", () => {
    const map = buildTouchMap({
      width: 2,
      neighbors: { "src/x.ts": ["src/y.ts"], "src/y.ts": ["src/x.ts"] },
      items: [
        { id: "a", changed: ["src/x.ts"] },
        { id: "b", changed: ["src/x.ts", "src/y.ts"] },
      ],
    })

    expect(map.pairs[0]?.reason).toBe("shared file")
    expect(map.pairs[0]?.files).toEqual(["src/x.ts"])
  })
})

describe("touch map determinism", () => {
  it("produces byte-identical output for the same tree", () => {
    const items = [
      { id: "a", changed: ["src/shared.ts", "src/z.ts"], declared: ["src/"] },
      { id: "b", changed: ["src/shared.ts"], dependsOn: ["a"] },
      { id: "c", changed: ["src/other.ts"] },
    ]
    const neighbors = { "src/z.ts": ["src/other.ts"], "src/other.ts": ["src/z.ts"] }
    const first = buildTouchMap({ items, neighbors, width: 2 })
    const second = buildTouchMap({ items, neighbors, width: 2 })
    expect(serializeTouchMap(first)).toBe(serializeTouchMap(second))
  })

  it("ignores neighbour-record insertion order", () => {
    const items = [
      { id: "a", changed: ["src/base.ts"] },
      { id: "b", changed: ["src/user.ts"] },
    ]
    const forward = { "src/base.ts": ["src/user.ts"], "src/user.ts": ["src/base.ts"] }
    const reversed = { "src/user.ts": ["src/base.ts"], "src/base.ts": ["src/user.ts"] }
    expect(serializeTouchMap(buildTouchMap({ items, neighbors: forward, width: 2 }))).toBe(
      serializeTouchMap(buildTouchMap({ items, neighbors: reversed, width: 2 })),
    )
  })

  it("round-trips through the persisted state and rejects corrupt data", () => {
    const map = buildTouchMap({
      width: 2,
      items: [
        { id: "a", changed: ["src/shared.ts"] },
        { id: "b", changed: ["src/shared.ts"] },
      ],
    })
    const parsed = parseTouchMap(serializeTouchMap(map))
    expect(parsed).toBeDefined()
    expect(serializeTouchMap(parsed!)).toBe(serializeTouchMap(map))
    expect(parseTouchMap('{"version":1,"items":[]}')).toBeUndefined()
    expect(parseTouchMap("not json")).toBeUndefined()
  })

  it("rejects duplicate item ids instead of silently merging them", () => {
    expect(() => buildTouchMap({ width: 2, items: [{ id: "a" }, { id: "a" }] })).toThrow(/duplicate item/)
  })
})

describe("declared zone parsing", () => {
  it("reads the files under a ## Точки кода section", () => {
    const ticket = [
      "# Ticket",
      "",
      "Context mentions `docs/roadmap.json` only in prose.",
      "",
      "## Точки кода",
      "",
      "- `packages/opencode/src/nocowboy/session/autopilot.ts` — selection",
      "- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts`",
      "",
      "## AC",
      "- `src/unrelated.ts` in the acceptance criteria",
    ].join("\n")

    expect(parseDeclaredZone(ticket)).toEqual([
      "packages/opencode/src/nocowboy/roadmap/merge-queue.ts",
      "packages/opencode/src/nocowboy/session/autopilot.ts",
    ])
  })

  it("prefers an explicit zone: line and drops wildcards", () => {
    const ticket = ["## Context", "zone: `src/a.ts`, `src/b/*.ts`, `/abs/path.ts`", "", "## Files", "- `src/other.ts`"].join("\n")
    expect(parseDeclaredZone(ticket)).toEqual(["src/a.ts"])
  })
})

describe("Autopilot batch selection uses the declared zone", () => {
  // ADR-025: a startable feature must carry a runnable verify or it is never
  // claimed, so the scheduling fixture rows carry one.
  const VERIFIED = [{ type: "cmd", command: "true" }]
  const summaryWithZones = () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned", verify: VERIFIED },
        { id: "b", status: "planned", verify: VERIFIED },
        { id: "c", status: "planned", verify: VERIFIED },
      ],
    })
    return {
      ...summary,
      zones: {
        a: ["src/shared.ts"],
        b: ["src/shared.ts"],
        c: ["src/disjoint.ts"],
      },
    }
  }

  it("takes one overlapping item and defers the second", () => {
    expect(Autopilot.batch(summaryWithZones(), 3)).toEqual(["a", "c"])
  })

  it("exposes the same map for batch-review instead of a second heuristic", () => {
    const map = Autopilot.batchTouchMap(summaryWithZones(), 3)
    expect(map).toBeDefined()
    expect(map!.pairs.find((pair) => pair.a === "b" && pair.b === "a" || pair.a === "a" && pair.b === "b")?.reason).toBe("shared file")
    expect(interactionSurface(map!).windows).toEqual([["a", "c"], ["b"]])
  })

  it("keeps the old full-width behaviour when no item declares a zone", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned", verify: VERIFIED },
        { id: "b", status: "planned", verify: VERIFIED },
      ],
    })
    expect(Autopilot.batch(summary, 2)).toEqual(["a", "b"])
    expect(Autopilot.batchTouchMap(summary, 2)).toBeUndefined()
  })

  it("attaches zones from the ticket source and the previous touch map", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-touch-zones-"))
    roots.push(root)
    mkdirSync(path.join(root, "docs", "backlog", "working", "1.0"), { recursive: true })
    writeFileSync(
      path.join(root, "docs", "backlog", "working", "1.0", "a.md"),
      ["# A", "", "## Точки кода", "- `src/declared.ts`", ""].join("\n"),
    )
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      JSON.stringify({
        features: [
          { id: "a", status: "planned", source: "docs/backlog/working/1.0/a.md" },
          { id: "b", status: "planned" },
        ],
      }),
    )
    const previous = buildTouchMap({ width: 1, items: [{ id: "b", changed: ["src/previous.ts"] }] })
    expect(writeTouchMapState(root, previous).ok).toBe(true)

    const summary = await Autopilot.readRoadmap(root)
    expect(summary.zones).toEqual({ a: ["src/declared.ts"], b: ["src/previous.ts"] })
  })
})

// ── Repo-backed queue: the same rule after the workers ──────────────────────

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpQueueRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-touch-queue-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  writeFileSync(path.join(root, "shared.txt"), Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n") + "\n")
  mkdirSync(path.join(root, "src"), { recursive: true })
  writeFileSync(path.join(root, "src", "base.ts"), "export const base = 1\n")
  writeFileSync(path.join(root, "src", "user.ts"), 'import { base } from "./base"\nexport const value = base\n')
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({
      features: [
        { id: "a", title: "A", status: "in_review", verify: ["test -f a.txt"] },
        { id: "b", title: "B", status: "in_review", verify: ["test -f b.txt"] },
      ],
    }),
  )
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

async function startReviewed(root: string, id: string): Promise<string> {
  const started = await start({ root, id })
  expect(started.ok).toBe(true)
  if (!started.ok) throw new Error(started.error)
  return started.info.directory
}

function recordReview(root: string, id: string): void {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  const written = writeReviewSection(root, id, {
    verdict: "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: [{ id: "AC1", status: "pass", evidence: "touch-map integration test" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
  })
  if (!written.ok) throw new Error(written.error)
}

describe("finishQueue touch-map gate", () => {
  it("merges items that share a changed file in different windows", async () => {
    const root = tmpQueueRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    const sharedA = readFileSync(path.join(a, "shared.txt"), "utf8").replace(/^line 1$/m, "line 1 (from a)")
    const sharedB = readFileSync(path.join(b, "shared.txt"), "utf8").replace(/^line 20$/m, "line 20 (from b)")
    writeFileSync(path.join(a, "shared.txt"), sharedA)
    writeFileSync(path.join(b, "shared.txt"), sharedB)
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    const result = await finishQueue({ root, ids: ["a", "b"] })

    expect(result.ok).toBe(true)
    expect(result.merged).toEqual(["a", "b"])
    expect(result.interaction?.windows).toEqual([["a"], ["b"]])
    const overlap = result.interaction?.overlaps.find((pair) => pair.reason === "shared file")
    expect(overlap?.files).toEqual(["shared.txt"])
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)

    // The persisted map is the same interaction surface batch-review reads.
    const persisted = readTouchMapState(root)
    expect(persisted).toBeDefined()
    expect(interactionSurface(persisted!)).toEqual(result.interaction!)
    expect(existsSync(path.join(root, TOUCH_MAP_STATE_PATH))).toBe(true)
  })

  it("catches a shared one-hop import neighbour from the real graph", async () => {
    const root = tmpQueueRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "src", "base.ts"), "// touched by a\nexport const base = 1\n")
    writeFileSync(path.join(b, "src", "user.ts"), '// touched by b\nimport { base } from "./base"\nexport const value = base\n')
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    const result = await finishQueue({ root, ids: ["a", "b"] })

    expect(result.ok).toBe(true)
    expect(result.merged).toEqual(["a", "b"])
    expect(result.interaction?.windows).toEqual([["a"], ["b"]])
    const overlap = result.interaction?.overlaps[0]
    expect(overlap?.reason).toBe("shared neighbor")
    expect(overlap?.files).toEqual(["src/base.ts", "src/user.ts"])
  })

  it("keeps disjoint items in one window", async () => {
    const root = tmpQueueRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "src", "base.ts"), "// a only\nexport const base = 1\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordReview(root, "a")
    recordReview(root, "b")

    const result = await finishQueue({ root, ids: ["a", "b"] })

    expect(result.ok).toBe(true)
    expect(result.interaction?.windows).toEqual([["a", "b"]])
    expect(result.interaction?.overlaps).toEqual([])
  })
})

describe("importNeighbors", () => {
  it("reads one-hop importers and importees from the tree", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-touch-graph-"))
    roots.push(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    writeFileSync(path.join(root, "src", "base.ts"), "export const base = 1\n")
    writeFileSync(path.join(root, "src", "mid.ts"), 'import { base } from "./base"\nexport const mid = base\n')
    writeFileSync(path.join(root, "src", "leaf.ts"), 'import { mid } from "./mid"\nexport const leaf = mid\n')
    // A worktree copy must not pollute the trunk graph.
    mkdirSync(path.join(root, ".nocowboy", "worktrees", "x", "src"), { recursive: true })
    writeFileSync(path.join(root, ".nocowboy", "worktrees", "x", "src", "base.ts"), 'import "./evil"\n')
    writeFileSync(path.join(root, ".nocowboy", "worktrees", "x", "src", "evil.ts"), "export const evil = 1\n")

    expect(importNeighbors(root, ["src/mid.ts"])).toEqual({
      "src/base.ts": ["src/mid.ts"],
      "src/mid.ts": ["src/base.ts", "src/leaf.ts"],
      "src/leaf.ts": ["src/mid.ts"],
    })
  })
})

describe("readDeclaredZone", () => {
  it("refuses a path outside the repository", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-touch-zone-"))
    roots.push(root)
    expect(readDeclaredZone(root, "../outside.md")).toEqual([])
    expect(readDeclaredZone(root, "/etc/passwd")).toEqual([])
  })
})
