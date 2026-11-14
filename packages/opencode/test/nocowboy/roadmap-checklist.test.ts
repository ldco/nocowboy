import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  addHidden,
  buildChecklist,
  queueReleaseNote,
  type RoadmapGoalOverlay,
} from "@/nocowboy/plugins/roadmap-checklist-model"
import {
  markRoadmapItemDone,
  readRoadmapChecklist,
  readRunningWorktrees,
} from "@/nocowboy/plugins/roadmap-checklist-source"
import { settleReviews } from "@/nocowboy/roadmap/archive"
import { MERGE_ARTIFACT_VERSION, writeMergeArtifact } from "@/nocowboy/roadmap/merge-artifact"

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

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

/** A git-backed project: "mark done" now needs a recorded merge audit. */
function tmpGitProject(features: unknown[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-checklist-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog", "working"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }, null, 2) + "\n",
  )
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

/** Record the complete v2 proof the status writer requires. */
function recordProof(root: string, id: string): void {
  const head = git(root, "rev-parse", "HEAD")
  const tree = git(root, "rev-parse", "HEAD^{tree}")
  const written = writeMergeArtifact(root, {
    version: MERGE_ARTIFACT_VERSION,
    feature: id,
    review: {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "vendor-b/model" },
      author: { agent: "worker", model: "vendor-a/model" },
      reviewed_tree: tree,
      ac: [{ id: "AC1", status: "pass", evidence: "covered by the stage tests" }],
      checks: [],
      at: "2026-11-04T00:00:00.000Z",
    },
    verify: {
      tree,
      commands: [{ cmd: "true", exit: 0, duration_ms: 1 }],
      at: "2026-11-04T00:00:00.000Z",
      source: "finish",
    },
    merge: {
      branch: `task/${id}`,
      merged_sha: head,
      head,
      tree,
      at: "2026-11-04T00:00:00.000Z",
      checks: [{ name: "head-is-branch-tip", ok: true }],
    },
  })
  if (!written.ok) throw new Error(written.error)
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

  it("keeps the release tag on queued rows so a retagged item is not read as leftover work", () => {
    const view = buildChecklist([
      { id: "A", status: "planned", version: "v1.29.0" },
      { id: "B", status: "planned", version: "v1.29.0" },
      { id: "C", status: "planned", version: "v1.30.0" },
    ])

    expect(view.queued.map((item) => item.id)).toEqual(["A", "B", "C"])
    expect(view.queued.map((item) => item.version)).toEqual(["v1.29.0", "v1.29.0", "v1.30.0"])
  })

  it("names one, two or many releases for the queue header", () => {
    expect(queueReleaseNote([])).toBeUndefined()
    expect(queueReleaseNote([{ version: "v1.29.0" }, { version: "v1.29.0" }])).toBe("v1.29.0")
    expect(queueReleaseNote([{ version: "v1.29.0" }, { version: "v1.30.0" }])).toBe("v1.29.0, v1.30.0")
    expect(
      queueReleaseNote([{ version: "v1.29.0" }, { version: "v1.30.0" }, { version: "v1.31.0" }, { version: "v2.0.0" }]),
    ).toBe("v1.29.0, v1.30.0 +2")
    // Rows without a tag never invent a release, and never print an empty note.
    expect(queueReleaseNote([{ version: undefined }, { version: "  " }])).toBeUndefined()
  })

  it("counts in-review work without pretending it is completed", () => {
    const view = buildChecklist([
      { id: "A", status: "in_review" },
      { id: "B", status: "done" },
      { id: "C", status: "planned" },
    ])

    expect(view.review.map((item) => item.id)).toEqual(["A"])
    expect(view.review[0]?.status).toBe("in_review")
    expect(view.done.map((item) => item.id)).toEqual(["B"])
    // In review is at risk of failing the audit, so it must not raise 1/3.
    expect(view.progress).toBe("1/3")
    expect(view.percent).toBe(33)
    expect(view.balanced).toBe(true)
    expect(
      view.doneTotal + view.review.length + view.running.length + view.queued.length + view.blocked.length,
    ).toBe(view.total)
  })

  it("ignores an unknown status like blocked and keeps it visible in Unknown", () => {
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
    expect(view.queued.map((item) => item.id)).toEqual(["A"])
    expect(view.active.map((item) => item.id)).toEqual(["A"])
    expect(view.blocked.map((item) => item.id)).toEqual(["B"])
    expect(view.blocked[0]?.status).toBe("blocked")
    // An unknown status cannot be classified, so the run ignores it the same
    // way it ignores blocked work. It is not queued and not startable; it stays
    // visible in Unknown with the raw value that needs fixing.
    expect(view.invalid.map((item) => item.id)).toEqual(["C"])
    expect(view.invalid[0]?.unknown).toBe(true)
    expect(view.invalid[0]?.statusUnknown).toBe("mystery-status")
    expect(view.excluded).toBe(1)
    expect(view.total).toBe(3)
    expect(view.doneTotal).toBe(1)
    expect(view.done.map((item) => item.id)).toEqual(["E"])
    // Abandoned history is a real row in its own fold section, not a bare
    // count, and it stays in the progress denominator: 1 of 4 real tickets.
    expect(view.archived.map((item) => item.id)).toEqual(["D"])
    expect(view.archived[0]?.status).toBe("archived")
    expect(view.source).toBe(5)
    expect(view.source).toBe(view.total + view.excluded + view.invalid.length)
    expect(view.balanced).toBe(true)
    expect(view.progress).toBe("1/4")
    expect(view.percent).toBe(25)
    expect(view.doneTotal + view.running.length + view.queued.length + view.blocked.length).toBe(view.total)
  })

  it("does not queue an entry whose status is missing", () => {
    const view = buildChecklist([{ id: "A" }, { id: "B", status: null as any }])

    expect(view.queued).toEqual([])
    expect(view.invalid.map((item) => item.id)).toEqual(["A", "B"])
    expect(view.invalid.map((item) => item.statusUnknown)).toEqual(["(missing)", "(missing)"])
    expect(view.total).toBe(0)
    expect(view.source).toBe(2)
    expect(view.balanced).toBe(true)
  })

  it("carries the review trail so the sidebar can explain an in-review wait", () => {
    const view = buildChecklist([
      {
        id: "A",
        status: "in_review",
        review: {
          started_at: "2026-11-04T00:00:00.000Z",
          failed_at: "2026-11-04T01:00:00.000Z",
          audit: { ok: false, at: "2026-11-04T01:00:00.000Z", error: "verify failed: exit 1" },
        },
      },
    ])

    expect(view.review).toHaveLength(1)
    expect(view.review[0]?.review?.audit?.ok).toBe(false)
    expect(view.review[0]?.review?.audit?.error).toContain("verify failed")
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
    expect(view.archived.map((item) => item.id)).toEqual(["excluded-1", "excluded-2", "excluded-3"])
    expect(view.progress).toBe("2/10")
  })

  it("accounts for every source entry in the 237/187/3/43 regression", () => {
    // The reported state: 187 completed + 3 in progress + 43 queued = 233,
    // while the header said 237. The four ghost items were 4 blocked rows
    // (wrongly left out of every counted section) plus archived history that
    // was wrongly inside the total. Reproduce the full shape and require every
    // single source entry to land in exactly one bucket.
    const features = [
      ...Array.from({ length: 187 }, (_, i) => ({ id: `done-${i}`, status: "done" })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `run-${i}`, status: "in_progress" })),
      ...Array.from({ length: 43 }, (_, i) => ({ id: `queued-${i}`, status: "planned" })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `blocked-${i}`, status: "blocked" })),
      { id: "archived-1", status: "abandoned" },
      { id: "archived-2", status: "removed" },
      { id: "archived-3", status: "cancelled" },
    ]

    const view = buildChecklist(features)

    expect(view.doneTotal).toBe(187)
    expect(view.running.length).toBe(3)
    expect(view.queued.length).toBe(43)
    expect(view.blocked.length).toBe(4)
    // The ghost four are visible in Blocked instead of vanishing.
    expect(view.total).toBe(237)
    expect(view.excluded).toBe(3)
    expect(view.source).toBe(features.length)
    expect(view.doneTotal + view.review.length + view.running.length + view.queued.length + view.blocked.length).toBe(
      view.total,
    )
    expect(view.total + view.excluded + view.invalid.length).toBe(view.source)
    expect(view.balanced).toBe(true)
    expect(view.archived).toHaveLength(3)
    expect(view.progress).toBe("187/240")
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
  it("sends an item to review, and only a passing audit archives it as done", () => {
    const root = tmpGitProject([
      { id: "A", title: "A", status: "planned", verify: ["true"] },
      { id: "B", title: "B", status: "planned" },
    ])
    recordProof(root, "A")

    const marked = markRoadmapItemDone(root, "A")
    expect(marked.ok).toBe(true)
    // A direct "done" write without a passing audit is a false positive, so the
    // source downgrades it to merged instead.
    expect(marked.deferred).toBe(true)
    expect(marked.archived?.moved).toBe(0)

    let active = readJSON(path.join(root, "docs", "roadmap.json"))
    const reviewed = active.features.find((feature: any) => feature.id === "A")
    expect(reviewed.status).toBe("merged")
    expect(typeof reviewed.review.started_at).toBe("string")

    const settled = settleReviews(root, { ok: true, at: "2026-11-04T00:00:00.000Z", head: "abc" })
    expect(settled.promoted).toEqual(["A"])
    expect(settled.archived?.moved).toBe(1)

    active = readJSON(path.join(root, "docs", "roadmap.json"))
    expect(active.features.map((feature: any) => feature.id)).toEqual(["B"])

    const finished = readJSON(path.join(root, "docs", "roadmap-finished.json"))
    expect(finished.features.map((feature: any) => feature.id)).toEqual(["A"])
    expect(finished.features[0].status).toBe("done")
    expect(finished.features[0].review.audit.ok).toBe(true)
    expect(finished.features[0].review.completed_at).toBe("2026-11-04T00:00:00.000Z")
  })

  it("refreshes after completion instead of sticking to the stale goal payload", () => {
    const root = tmpGitProject([
      { id: "A", title: "A", status: "planned", verify: ["true"] },
      { id: "B", title: "B", status: "planned" },
    ])
    recordProof(root, "A")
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

    // A is merged, not done: the stale goal payload cannot resurrect it as
    // active, and the progress block must not count it as completed.
    const reviewing = readRoadmapChecklist(root, stale)
    expect(reviewing.error).toBeUndefined()
    expect(reviewing.checklist?.active.map((item) => item.id)).toEqual(["B"])
    expect(reviewing.checklist?.merged.map((item) => item.id)).toEqual(["A"])
    expect(reviewing.checklist?.done.map((item) => item.id)).toEqual([])
    expect(reviewing.checklist?.doneTotal).toBe(0)
    expect(reviewing.checklist?.percent).toBe(0)
    expect(reviewing.checklist?.stage).toBeUndefined()

    // Only the audit can complete it.
    expect(settleReviews(root, { ok: true, at: "2026-11-04T00:00:00.000Z" }).promoted).toEqual(["A"])
    const after = readRoadmapChecklist(root, stale)
    expect(after.error).toBeUndefined()
    expect(after.checklist?.active.map((item) => item.id)).toEqual(["B"])
    expect(after.checklist?.review).toEqual([])
    expect(after.checklist?.done.map((item) => item.id)).toEqual(["A"])
    expect(after.checklist?.doneCount).toBe(1)
    expect(after.checklist?.doneTotal).toBe(1)
    expect(after.checklist?.stage).toBeUndefined()
  })

  it("keeps a merged item merged when the audit fails, with the trail", () => {
    const root = tmpGitProject([{ id: "A", title: "A", status: "planned" }])
    recordProof(root, "A")
    expect(markRoadmapItemDone(root, "A").deferred).toBe(true)

    const settled = settleReviews(root, {
      ok: false,
      at: "2026-11-04T00:00:00.000Z",
      head: "deadbeef",
      error: "boom: verify failed",
    })
    expect(settled.returned).toEqual(["A"])
    expect(settled.promoted).toEqual([])

    const active = readJSON(path.join(root, "docs", "roadmap.json"))
    const feature = active.features.find((item: any) => item.id === "A")
    expect(feature.status).toBe("merged")
    expect(feature.review.failed_at).toBe("2026-11-04T00:00:00.000Z")
    expect(feature.review.audit.ok).toBe(false)
    expect(feature.notes).toContain("Completion audit FAILED")
    expect(feature.notes).toContain("boom")
  })

  it("reads a worktree with a dispatched worker as running and ignores remnants", () => {
    const root = tmpProject([
      { id: "b-52", title: "cache", status: "planned" },
      { id: "b-53", title: "store", status: "planned" },
    ])
    const worktrees = path.join(root, ".nocowboy", "worktrees")
    mkdirSync(path.join(worktrees, "b-52"), { recursive: true })
    writeFileSync(path.join(worktrees, "b-52", ".git"), "gitdir: /tmp/repo/.git/worktrees/b-52\n")
    // A dispatched agent writes its session record; that is the running signal.
    mkdirSync(path.join(worktrees, ".sessions"), { recursive: true })
    writeFileSync(path.join(worktrees, ".sessions", "b-52.worker.id"), "ses_52\n")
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


describe("readRunningWorktrees: a directory is not a worker", () => {
  it("ignores a worktree left behind before any agent was dispatched", () => {
    // The PM4 phantom: `start` created the directory and `.git`, then the
    // process died. Nothing was ever worked on, but the sidebar said
    // "In progress 1".
    const root = tmpProject([{ id: "ghost", status: "planned" }])
    mkdirSync(path.join(root, ".nocowboy", "worktrees", "ghost"), { recursive: true })
    writeFileSync(path.join(root, ".nocowboy", "worktrees", "ghost", ".git"), "gitdir: /nowhere\n")

    expect(readRunningWorktrees(root)).toEqual([])

    // A dispatched worker writes its session record; that is the evidence.
    mkdirSync(path.join(root, ".nocowboy", "worktrees", ".sessions"), { recursive: true })
    writeFileSync(path.join(root, ".nocowboy", "worktrees", ".sessions", "ghost.worker.id"), "ses_1\n")
    expect(readRunningWorktrees(root)).toEqual(["ghost"])
  })

  it("counts a reviewer session too, and ignores a non-worktree directory", () => {
    const root = tmpProject([{ id: "a", status: "planned" }, { id: "b", status: "planned" }])
    const worktrees = path.join(root, ".nocowboy", "worktrees")
    mkdirSync(path.join(worktrees, ".sessions"), { recursive: true })
    mkdirSync(path.join(worktrees, "a"), { recursive: true })
    writeFileSync(path.join(worktrees, "a", ".git"), "gitdir: /nowhere\n")
    writeFileSync(path.join(worktrees, ".sessions", "a.reviewer.id"), "ses_2\n")
    // A bare directory without `.git` is not a worktree at all.
    mkdirSync(path.join(worktrees, "b"), { recursive: true })
    writeFileSync(path.join(worktrees, ".sessions", "b.worker.id"), "ses_3\n")

    expect(readRunningWorktrees(root)).toEqual(["a"])
  })
})
