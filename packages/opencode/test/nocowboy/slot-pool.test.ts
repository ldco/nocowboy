import { afterEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  SLOT_RELEASE_HISTORY,
  clearSlotPool,
  emptySlotPool,
  planSlots,
  readSlotPool,
  releaseClaim,
  slotPoolPath,
  stepSlots,
  writeSlotPool,
  type SlotPoolState,
} from "@/nocowboy/roadmap/slot-pool"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { auditPending, type Goal } from "@/nocowboy/session/goal"

const roots: string[] = []

function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-slot-pool-"))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

/** A fake clock: every read advances one second, so runs are reproducible. */
function clock(): () => string {
  let at = Date.parse("2026-01-02T00:00:00.000Z")
  return () => {
    const now = new Date(at).toISOString()
    at += 1_000
    return now
  }
}

interface Row {
  id: string
  status?: string
  depends_on?: string[]
  notes?: string
  review?: { audit?: { ok?: boolean } }
  verify?: Array<{ type: string; command?: string }>
}

function summaryOf(rows: Row[]): Autopilot.RoadmapSummary {
  // ADR-025: a feature with no runnable verify cannot merge, so a scheduling
  // fixture row carries one unless the test is explicitly about the
  // unverifiable case (which then passes `unverifiable` itself).
  const features = rows.map((row) => (row.verify ? row : { ...row, verify: [{ type: "cmd", command: "true" }] }))
  return Autopilot.roadmapSummaryFrom({ features })
}

function ids(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `item-${String(index + 1).padStart(2, "0")}`,
  )
}

/** Pool state with the given active claims, in roadmap order. */
function claimedState(
  claimIds: string[],
  width: number,
  at: string,
): SlotPoolState {
  return {
    ...emptySlotPool(width, at),
    claims: claimIds.map((id) => ({ id, claimedAt: at })),
  }
}

function goal(): Goal {
  return {
    condition: "Autopilot run complete: the roadmap",
    react: 0,
    maxTurns: 20,
    createdAt: 0,
    auto: true,
    roadmap: true,
  }
}

describe("planSlots — the pure durable transition", () => {
  it("claims only admission entries, in roadmap order, capped by the width", () => {
    const now = clock()
    const state = emptySlotPool(3, now())
    const plan = planSlots({
      state,
      order: ["c", "a", "b", "d"],
      admission: ["b", "c", "a", "d"],
      statuses: { a: "planned", b: "planned", c: "planned", d: "planned" },
      now: now(),
    })
    expect(plan.claimed).toEqual(["c", "a", "b"])
    expect(plan.active).toEqual(["c", "a", "b"])
    expect(plan.free).toBe(0)
    // `d` was admissible but had no slot.
    expect(plan.state.claims.map((claim) => claim.id)).toEqual(["c", "a", "b"])
  })

  it("releases a merged claim with the merge reason and refills its slot", () => {
    const now = clock()
    const state = claimedState(["a", "b", "c"], 3, now())
    const plan = planSlots({
      state,
      order: ["a", "b", "c", "d"],
      admission: ["d"],
      statuses: {
        a: "in_progress",
        b: "merged",
        c: "in_progress",
        d: "planned",
      },
      now: now(),
    })
    expect(plan.released.map((release) => release.id)).toEqual(["b"])
    expect(plan.released[0]?.outcome).toBe("merged")
    expect(plan.released[0]?.reason).toContain("merged into the trunk")
    expect(plan.claimed).toEqual(["d"])
    expect(plan.active).toEqual(["a", "c", "d"])
  })

  it("releases a blocked claim with the exact recorded reason", () => {
    const now = clock()
    const state = claimedState(["a", "b"], 2, now())
    const plan = planSlots({
      state,
      order: ["a", "b", "c"],
      admission: ["c"],
      statuses: { a: "blocked", b: "in_progress", c: "planned" },
      reasons: { a: "blocked: unmet dependencies: x, y" },
      now: now(),
    })
    expect(plan.released).toEqual([
      expect.objectContaining({
        id: "a",
        outcome: "blocked",
        reason: "blocked: unmet dependencies: x, y",
      }),
    ])
    expect(plan.active).toEqual(["b", "c"])
  })

  it("never claims an item whose depends_on is not satisfied", () => {
    const now = clock()
    const state = emptySlotPool(4, now())
    const blocked = planSlots({
      state,
      order: ["a", "b"],
      admission: ["b"],
      statuses: { a: "planned", b: "planned" },
      deps: { b: ["a"] },
      satisfied: [],
      now: now(),
    })
    expect(blocked.claimed).toEqual([])
    expect(blocked.active).toEqual([])

    const allowed = planSlots({
      state,
      order: ["a", "b"],
      admission: ["b"],
      statuses: { a: "done", b: "planned" },
      deps: { b: ["a"] },
      satisfied: ["a"],
      now: now(),
    })
    expect(allowed.claimed).toEqual(["b"])
  })

  it("dedupes a corrupted state and a repeated admission entry", () => {
    const now = clock()
    const state = claimedState(["c", "c", "a"], 3, now())
    const plan = planSlots({
      state,
      order: ["a", "b", "c"],
      admission: ["b", "b"],
      statuses: { a: "in_progress", b: "planned", c: "in_progress" },
      now: now(),
    })
    expect(plan.active).toEqual(["a", "b", "c"])
    expect(plan.claimed).toEqual(["b"])
    expect(new Set(plan.state.claims.map((claim) => claim.id)).size).toBe(
      plan.state.claims.length,
    )
  })

  it("records releases but claims nothing when filling is disabled (audit gate)", () => {
    const now = clock()
    const state = claimedState(["a"], 2, now())
    const plan = planSlots({
      state,
      order: ["a", "b"],
      admission: ["b"],
      statuses: { a: "merged", b: "planned" },
      fill: false,
      now: now(),
    })
    expect(plan.released.map((release) => release.id)).toEqual(["a"])
    expect(plan.active).toEqual([])
    expect(plan.claimed).toEqual([])
  })

  it("releases a claim whose item was removed from the roadmap", () => {
    const now = clock()
    const state = claimedState(["gone", "a"], 3, now())
    const plan = planSlots({
      state,
      order: ["a", "b"],
      known: ["a", "b"],
      admission: ["b"],
      statuses: { a: "in_progress", b: "planned" },
      now: now(),
    })
    expect(plan.released).toEqual([
      expect.objectContaining({ id: "gone", outcome: "removed" }),
    ])
    expect(plan.active).toEqual(["a", "b"])
  })

  it("adopts in-flight work but refuses an id the roadmap cannot classify", () => {
    const now = clock()
    const plan = planSlots({
      state: emptySlotPool(3, now()),
      order: ["a", "b", "c"],
      admission: ["c"],
      statuses: { a: "in_progress", stale: undefined, c: "planned" },
      inFlight: ["a", "stale"],
      now: now(),
    })
    expect(plan.active).toEqual(["a", "c"])
    expect(plan.claimed).toEqual(["c"])
  })

  it("bounds the release history and clamps a useless width to one", () => {
    const now = clock()
    const history = Array.from(
      { length: SLOT_RELEASE_HISTORY },
      (_, index) => ({
        id: `old-${index}`,
        at: "2026-01-01T00:00:00.000Z",
        outcome: "merged" as const,
        reason: "merged",
      }),
    )
    const state: SlotPoolState = {
      ...emptySlotPool(0, now()),
      releases: history,
    }
    const plan = planSlots({
      state,
      order: ["a", "b"],
      admission: ["a", "b"],
      statuses: { a: "in_progress", b: "planned" },
      now: now(),
    })
    expect(plan.state.width).toBe(1)
    // Width 1 fits exactly one claim; `b` never gets a slot in this step.
    expect(plan.active).toEqual(["a"])
    expect(plan.claimed).toEqual(["a"])
    expect(plan.state.releases.length).toBe(SLOT_RELEASE_HISTORY)
  })
})

describe("slot pool durability", () => {
  it("continues from the persisted pool after a restart and never duplicates a claim", () => {
    const now = clock()
    const root = tmpRoot()
    const all = ids(20)
    const summary = summaryOf(all.map((id) => ({ id, status: "planned" })))

    const first = stepSlots({
      root,
      width: 8,
      order: summary.order ?? [],
      admission: Autopilot.batch(summary, 8),
      statuses: Object.fromEntries(all.map((id) => [id, "planned"])),
      now: now(),
    })
    expect(first.claimed).toEqual(all.slice(0, 8))

    // The process dies here. A new process reads the same file: no new claim is
    // created for an item that already holds a slot.
    const persisted = readSlotPool(root)
    expect(persisted?.claims.map((claim) => claim.id)).toEqual(all.slice(0, 8))
    const restarted = stepSlots({
      root,
      width: 8,
      order: summary.order ?? [],
      admission: Autopilot.batch(summary, 8),
      statuses: Object.fromEntries(all.map((id) => [id, "planned"])),
      now: now(),
    })
    expect(restarted.claimed).toEqual([])
    expect(restarted.active).toEqual(all.slice(0, 8))
    const file = JSON.parse(
      readFileSync(slotPoolPath(root), "utf8"),
    ) as SlotPoolState
    expect(new Set(file.claims.map((claim) => claim.id)).size).toBe(
      file.claims.length,
    )
    expect(file.claims.length).toBe(8)
  })

  it("treats a corrupt file as no record and recovers from worktrees", () => {
    const root = tmpRoot()
    mkdirSync(path.dirname(slotPoolPath(root)), { recursive: true })
    writeFileSync(slotPoolPath(root), "{ torn")
    expect(readSlotPool(root)).toBeUndefined()
    clearSlotPool(root)
    expect(existsSync(slotPoolPath(root))).toBe(false)
  })

  it("writes atomically and leaves no temporary file behind", () => {
    const now = clock()
    const root = tmpRoot()
    const state = claimedState(["a"], 2, now())
    writeSlotPool(root, state)
    expect(readSlotPool(root)).toEqual(state)
    const leftovers = readdirSync(path.dirname(slotPoolPath(root))).filter(
      (name) => name.includes(".tmp"),
    )
    expect(leftovers).toEqual([])
  })

  it("ghost in_review rows (no worktree) never consume a slot when the worktree set is known", () => {
    // The PM4 shape: 28 rows demoted by a failing audit, none of them with a
    // worktree. Adopting them as in-flight filled the width 8 pool with ghosts,
    // free slots became 0 and the refill from the queue stopped.
    const root = tmpRoot()
    const gate = clock()
    const ghosts = ids(28).map((id) => ({ id, status: "in_review" }))
    const fresh = Array.from({ length: 8 }, (_, index) => ({ id: `fresh-${String(index + 1).padStart(2, "0")}`, status: "planned" }))
    const summary = summaryOf([...ghosts, ...fresh])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 8,
      existingWorktrees: [],
      worktreeEvidence: true,
      now: gate(),
    })
    expect(pooled.claimed).toEqual(fresh.map((row) => row.id))
    expect(pooled.active).toEqual(fresh.map((row) => row.id))
    expect(pooled.active.length).toBe(8)
    expect(pooled.released).toEqual([])
  })

  it("keeps in_progress rows admissible but bounded by the width", () => {
    // A status row with no worktree is still work the pool MAY claim (its code
    // is unfinished), but never more than the width at a time.
    const root = tmpRoot()
    const gate = clock()
    const ghosts = ids(28).map((id) => ({ id, status: "in_progress" }))
    const summary = summaryOf(ghosts)
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 8,
      inProgress: ghosts.map((row) => row.id),
      existingWorktrees: [],
      worktreeEvidence: true,
      now: gate(),
    })
    expect(pooled.active.length).toBe(8)
    expect(pooled.free).toBe(0)
    expect(pooled.claimed.length).toBe(8)
  })

  it("adopts open worktrees and in-progress rows on the first step of a new process", () => {
    const root = tmpRoot()
    const gate = clock()
    const summary = summaryOf([
      { id: "item-01", status: "in_progress" },
      { id: "item-02", status: "in_progress" },
      { id: "item-03", status: "planned" },
      { id: "item-04", status: "planned" },
      { id: "item-05", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 4,
      existingWorktrees: ["item-01"],
      now: gate(),
    })
    expect(pooled.active).toEqual(["item-01", "item-02", "item-03", "item-04"])
    expect(pooled.claimed).toEqual(["item-03", "item-04"])
  })
})

describe("Autopilot rework admission", () => {
  it("a merged row whose latest audit failed is rework, and rework leads the batch", () => {
    const summary = summaryOf([
      { id: "fresh", status: "planned" },
      { id: "broken", status: "merged", review: { audit: { ok: false } } },
      { id: "waiting", status: "merged" },
    ])
    expect(summary.rework).toEqual(["broken"])
    // A merged row with no verdict yet is simply awaiting the audit.
    expect(Autopilot.batch(summary, 2)).toEqual(["broken", "fresh"])
  })

  it("a merged row whose audit passed is not rework", () => {
    const summary = summaryOf([{ id: "ok", status: "merged", review: { audit: { ok: true } } }])
    expect(summary.rework ?? []).toEqual([])
    expect(Autopilot.batch(summary, 2)).toEqual([])
  })
})

describe("Autopilot.poolBatch — 20 items, W=8, fake clock", () => {
  it("starts item 9 before items 1-8 are all merged", () => {
    const root = tmpRoot()
    const gate = clock()
    const all = ids(20)
    const planned = summaryOf(all.map((id) => ({ id, status: "planned" })))

    const first = Autopilot.poolBatch({
      root,
      summary: planned,
      width: 8,
      now: gate(),
    })
    expect(first.claimed).toEqual(all.slice(0, 8))
    expect(first.active).toEqual(all.slice(0, 8))
    expect(first.free).toBe(0)

    // The workers are dispatched; only item-03 has merged. Items 1,2,4-8 are
    // still in flight — the pool must not wait for the whole wave.
    const mixed = summaryOf(
      all.map((row, index) => ({
        id: row,
        status:
          index < 8
            ? row === "item-03"
              ? "merged"
              : "in_progress"
            : "planned",
      })),
    )
    const second = Autopilot.poolBatch({
      root,
      summary: mixed,
      width: 8,
      now: gate(),
    })
    expect(second.released.map((release) => release.id)).toEqual(["item-03"])
    expect(second.claimed).toEqual(["item-09"])
    expect(second.active).toContain("item-09")
    // Slot refill happened while 4-8 were still in flight.
    expect(second.active).toContain("item-04")
    expect(second.active).not.toContain("item-03")
    expect(second.active.length).toBe(8)
  })

  it("never claims a dependent before its prerequisite is done", () => {
    const root = tmpRoot()
    const gate = clock()
    const blocked = summaryOf([
      { id: "prereq", status: "planned" },
      { id: "dependent", status: "planned", depends_on: ["prereq"] },
    ])
    const first = Autopilot.poolBatch({ root, summary: blocked, width: 2, now: gate() })
    expect(first.active).toEqual(["prereq"])

    // Only when the prerequisite is done does the dependent become admissible.
    const readySummary = summaryOf([
      { id: "prereq", status: "done" },
      { id: "dependent", status: "planned", depends_on: ["prereq"] },
    ])
    const second = Autopilot.poolBatch({ root, summary: readySummary, width: 2, now: gate() })
    expect(second.released.map((release) => release.id)).toEqual(["prereq"])
    expect(second.claimed).toEqual(["dependent"])
  })

  it("keeps claims in roadmap order even when the state is shuffled", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["c", "a"], 3, gate()))
    const summary = summaryOf([
      { id: "a", status: "in_progress" },
      { id: "b", status: "planned" },
      { id: "c", status: "in_progress" },
      { id: "d", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 3,
      now: gate(),
    })
    expect(pooled.active).toEqual(["a", "b", "c"])
    expect(pooled.claimed).toEqual(["b"])
  })

  it("frees a blocked item's slot with its unmet dependencies as the reason", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["blocked-item"], 2, gate()))
    const summary = summaryOf([
      { id: "blocked-item", status: "blocked", depends_on: ["prereq"] },
      { id: "prereq", status: "planned" },
      { id: "unrelated", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 2,
      now: gate(),
    })
    expect(pooled.released).toEqual([
      expect.objectContaining({
        id: "blocked-item",
        outcome: "blocked",
        reason: "blocked: unmet dependencies: prereq",
      }),
    ])
    // Blocked work gates the queue: only the item that unblocks it may start,
    // never unrelated planned work.
    expect(pooled.active).toEqual(["prereq"])
    expect(pooled.active).not.toContain("unrelated")
  })

  it("frees a blocked item with the recorded blocker instead of a generic reason", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-04"], 2, gate()))
    const summary = summaryOf([
      {
        id: "item-04",
        status: "blocked",
        notes: "BLOCKED at 2026-01-02T00:00:00.000Z: reviewer found a missing acceptance criterion",
      },
      { id: "item-05", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({ root, summary, width: 2, now: gate() })
    expect(pooled.released[0]?.reason).toBe(
      "BLOCKED at 2026-01-02T00:00:00.000Z: reviewer found a missing acceptance criterion",
    )
    // The blocker needs a decision, not a worker: the slot is free, but no
    // unrelated planned item is admitted over an unresolved blocker.
    expect(pooled.active).toEqual([])
    expect(pooled.free).toBe(2)
  })

  it("releases abandoned, cancelled and removed claims and refills the freed slots", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01", "item-02", "item-03"], 3, gate()))
    const summary = summaryOf([
      {
        id: "item-01",
        status: "abandoned",
        notes: "ABANDONED at 2026-01-01T00:00:00.000Z: superseded by item-04",
      },
      {
        id: "item-02",
        status: "cancelled",
        notes: "CANCELLED at 2026-01-01T00:00:00.000Z: pulled from the release",
      },
      { id: "item-03", status: "removed" },
      { id: "item-04", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({ root, summary, width: 3, now: gate() })
    expect(pooled.released.map((release) => release.id)).toEqual(["item-01", "item-02", "item-03"])
    expect(pooled.released.find((release) => release.id === "item-01")).toEqual(
      expect.objectContaining({
        outcome: "abandoned",
        reason: "ABANDONED at 2026-01-01T00:00:00.000Z: superseded by item-04",
      }),
    )
    expect(pooled.released.find((release) => release.id === "item-02")).toEqual(
      expect.objectContaining({
        outcome: "cancelled",
        reason: "CANCELLED at 2026-01-01T00:00:00.000Z: pulled from the release",
      }),
    )
    expect(pooled.released.find((release) => release.id === "item-03")).toEqual(
      expect.objectContaining({ outcome: "removed" }),
    )
    // The freed slot is filled by the next ready planned item, not left idle.
    expect(pooled.claimed).toEqual(["item-04"])
    expect(pooled.active).toEqual(["item-04"])
    expect(pooled.free).toBe(2)
  })

  it("adopts an in_review item and does not hand its slot to a new planned item", () => {
    const root = tmpRoot()
    const gate = clock()
    const summary = summaryOf([
      { id: "review-01", status: "in_review" },
      { id: "next-01", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({ root, summary, width: 1, now: gate() })
    expect(pooled.active).toEqual(["review-01"])
    expect(pooled.claimed).toEqual([])
  })

  it("claims nothing new while a review has spent its subagent retry budget", () => {
    const root = tmpRoot()
    const gate = clock()
    const summary = summaryOf([
      { id: "review-01", status: "in_review" },
      { id: "next-01", status: "planned" },
      { id: "next-02", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 2,
      stuckReviews: [{ item: "review-01", agent: "reviewer", attempts: 3, max: 3 }],
      now: gate(),
    })
    expect(pooled.active).toEqual(["review-01"])
    expect(pooled.claimed).toEqual([])
    expect(pooled.free).toBe(1)
  })

  it("does not claim while completion-audit is pending, and still releases finished work", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 2, gate()))
    const summary = summaryOf([
      { id: "item-01", status: "merged" },
      { id: "item-02", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 2,
      fill: false,
      now: gate(),
    })
    expect(pooled.released.map((release) => release.id)).toEqual(["item-01"])
    expect(pooled.active).toEqual([])
    expect(pooled.claimed).toEqual([])
  })
})

describe("resume adopts and refills — inherited work never idles the pool", () => {
  it("fills the remaining slots immediately when worktrees from the previous process are open", () => {
    const root = tmpRoot()
    const gate = clock()
    const inherited = ["item-01", "item-02", "item-03", "item-04", "item-05"]
    const planned = [...inherited, "item-06", "item-07", "item-08"]
    const summary = summaryOf(planned.map((id) => ({ id, status: "planned" })))

    // Exactly the PM4 shape: five open worktrees, no `in_progress` row, width 8.
    // The inherited five occupy five slots; the pool fills the other three now,
    // instead of idling them until the inherited work drains (ADR-020).
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 8,
      existingWorktrees: inherited,
      now: gate(),
    })
    expect(pooled.active).toEqual(planned)
    expect(pooled.claimed).toEqual(["item-06", "item-07", "item-08"])
    expect(pooled.free).toBe(0)
    expect(readSlotPool(root)?.claims.map((claim) => claim.id)).toEqual(planned)
  })

  it("never claims an id that is already in flight", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 3, gate()))
    const summary = summaryOf([
      { id: "item-01", status: "planned" },
      { id: "item-02", status: "planned" },
      { id: "item-03", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 3,
      existingWorktrees: ["item-01"],
      now: gate(),
    })
    expect(pooled.active).toEqual(["item-01", "item-02", "item-03"])
    expect(pooled.claimed).toEqual(["item-02", "item-03"])
    expect(readSlotPool(root)?.claims.map((claim) => claim.id)).toEqual(["item-01", "item-02", "item-03"])
  })

  it("refills a freed slot on the next step after a merge", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01", "item-02"], 2, gate()))
    const summary = summaryOf([
      { id: "item-01", status: "merged" },
      { id: "item-02", status: "planned" },
      { id: "item-03", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({ root, summary, width: 2, now: gate() })
    expect(pooled.released.map((release) => release.id)).toEqual(["item-01"])
    expect(pooled.claimed).toEqual(["item-03"])
    expect(pooled.active).toEqual(["item-02", "item-03"])
  })
})

describe("a corrupt pool file degrades to adoption and refill", () => {
  it("adopts the worktrees on disk and fills instead of blocking forever", () => {
    const root = tmpRoot()
    const gate = clock()
    mkdirSync(path.dirname(slotPoolPath(root)), { recursive: true })
    writeFileSync(slotPoolPath(root), "{ not json", "utf8")
    const summary = summaryOf([
      { id: "item-01", status: "planned" },
      { id: "item-02", status: "planned" },
      { id: "item-03", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 3,
      existingWorktrees: ["item-01"],
      worktreeEvidence: true,
      now: gate(),
    })
    // The worktree is the durable truth: adopt it, fill the rest. A torn file
    // must never park the pool in a permanent no-claim state.
    expect(pooled.active).toEqual(["item-01", "item-02", "item-03"])
    expect(pooled.claimed).toEqual(["item-02", "item-03"])
    expect(readSlotPool(root)?.claims.map((claim) => claim.id)).toEqual(["item-01", "item-02", "item-03"])
  })

  it("reads a legacy file with a barrier field as a normal pool and drops the field", () => {
    const root = tmpRoot()
    const gate = clock()
    mkdirSync(path.dirname(slotPoolPath(root)), { recursive: true })
    writeFileSync(
      slotPoolPath(root),
      JSON.stringify({
        version: 1,
        width: 3,
        claims: [{ id: "item-01", claimedAt: gate() }],
        releases: [],
        barrier: { runId: "run-1", ids: ["item-01"] },
        updatedAt: gate(),
      }),
      "utf8",
    )
    const summary = summaryOf([
      { id: "item-01", status: "planned" },
      { id: "item-02", status: "planned" },
      { id: "item-03", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 3,
      existingWorktrees: ["item-01"],
      worktreeEvidence: true,
      now: gate(),
    })
    expect(pooled.active).toEqual(["item-01", "item-02", "item-03"])
    expect(pooled.claimed).toEqual(["item-02", "item-03"])
    expect(JSON.parse(readFileSync(slotPoolPath(root), "utf8")).barrier).toBeUndefined()
  })
})

describe("evidence-less claims — a claim that never became work", () => {
  it("releases it when the complete worktree set is known", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01", "item-02"], 3, gate()))
    const summary = summaryOf([
      { id: "item-01", status: "planned" },
      { id: "item-02", status: "planned", depends_on: ["item-01"] },
      { id: "item-03", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 3,
      existingWorktrees: ["item-01"],
      worktreeEvidence: true,
      now: gate(),
    })
    expect(pooled.released.map((release) => release.id)).toEqual(["item-02"])
    expect(pooled.released[0]?.outcome).toBe("abandoned")
    expect(pooled.released[0]?.reason).toContain("never became work")
    expect(pooled.active).toEqual(["item-01", "item-03"])
    // Not admissible yet (its dependency is not done) — released, not churned.
    expect(pooled.claimed).toEqual(["item-03"])
  })

  it("keeps the claim when the worktree set is unknown (isolation off / status failed)", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 1, gate()))
    const summary = summaryOf([
      { id: "item-01", status: "planned" },
      { id: "item-02", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({ root, summary, width: 1, now: gate() })
    expect(pooled.released).toEqual([])
    expect(pooled.active).toEqual(["item-01"])
  })
})

describe("releaseClaim — a merge frees its slot immediately", () => {
  it("removes the claim, records one merged release and reports the change", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01", "item-02"], 2, gate()))
    expect(releaseClaim({ root, id: "item-01", now: gate() })).toBe(true)
    const state = readSlotPool(root)
    expect(state?.claims.map((claim) => claim.id)).toEqual(["item-02"])
    expect(state?.releases).toEqual([
      expect.objectContaining({ id: "item-01", outcome: "merged" }),
    ])
    expect(state?.releases[0]?.reason).toContain("merged into the trunk")
  })

  it("keeps the recorded reason when the caller supplies one", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 1, gate()))
    expect(
      releaseClaim({
        root,
        id: "item-01",
        reason: "queue drain merged it into the trunk",
        now: gate(),
      }),
    ).toBe(true)
    expect(readSlotPool(root)?.releases[0]?.reason).toBe(
      "queue drain merged it into the trunk",
    )
  })

  it("is a no-op on a second call: the claim is gone and history is unchanged", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 1, gate()))
    expect(releaseClaim({ root, id: "item-01", now: gate() })).toBe(true)
    const after = readSlotPool(root)
    expect(releaseClaim({ root, id: "item-01", now: gate() })).toBe(false)
    expect(readSlotPool(root)).toEqual(after)
    expect(after?.releases.length).toBe(1)
  })

  it("is a no-op for an unknown id and never creates a pool to say so", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 1, gate()))
    const before = readSlotPool(root)
    expect(releaseClaim({ root, id: "item-99", now: gate() })).toBe(false)
    expect(readSlotPool(root)).toEqual(before)

    const bare = tmpRoot()
    expect(releaseClaim({ root: bare, id: "item-01" })).toBe(false)
    expect(existsSync(slotPoolPath(bare))).toBe(false)
  })

  it("records an abandoned claim honestly: an abort is not a merge", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 2, gate()))
    expect(releaseClaim({ root, id: "item-01", outcome: "abandoned", now: gate() })).toBe(true)
    const state = readSlotPool(root)
    expect(state?.claims).toEqual([])
    expect(state?.releases[0]).toMatchObject({ id: "item-01", outcome: "abandoned" })
    expect(state?.releases[0]?.reason).toBe("abandoned")
  })

  it("lets the next pool step fill the freed slot as free, not as a release", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01", "item-02"], 2, gate()))
    expect(releaseClaim({ root, id: "item-01", now: gate() })).toBe(true)

    // The merge already wrote `merged` to the roadmap; the claim is what used
    // to lag behind. The step must see the free slot and claim the next item.
    const summary = summaryOf([
      { id: "item-01", status: "merged" },
      { id: "item-02", status: "in_progress" },
      { id: "item-03", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({ root, summary, width: 2, now: gate() })
    expect(pooled.released).toEqual([])
    expect(pooled.claimed).toEqual(["item-03"])
    expect(pooled.active).toEqual(["item-02", "item-03"])
    expect(pooled.free).toBe(0)
    // One release in history, not two: the step did not re-record the merge.
    expect(readSlotPool(root)?.releases.length).toBe(1)
  })
})

describe("completion-audit gate — merged is not done", () => {
  it("does not promote a merge: the pool releases it as merged, completion-audit owns done", () => {
    const root = tmpRoot()
    const gate = clock()
    writeSlotPool(root, claimedState(["item-01"], 2, gate()))
    const summary = summaryOf([
      { id: "item-01", status: "merged", review: { audit: { ok: true } } },
      { id: "item-02", status: "planned" },
    ])
    const pooled = Autopilot.poolBatch({
      root,
      summary,
      width: 2,
      now: gate(),
    })
    expect(pooled.released[0]?.outcome).toBe("merged")
    // The merged row keeps the run open until the audit promotes it.
    expect(Autopilot.roadmapComplete(summary)).toBe(false)
    expect(Autopilot.runShouldEnd(goal(), summary, true)).toBe(false)
    expect(Autopilot.runShouldEnd(goal(), summary, false)).toBe(false)
  })

  it("defers completion-audit while work is ready and runs it when the pool drains", () => {
    const target = goal()
    expect(
      auditPending(target, {
        inProgress: [],
        inReview: [],
        merged: ["item-01"],
        ready: ["item-02"],
      }),
    ).toBe(false)
    expect(
      auditPending(target, {
        inProgress: [],
        inReview: [],
        merged: ["item-01"],
        ready: [],
      }),
    ).toBe(true)
    // An in-flight item is not drained: the audit must not skip its verify.
    expect(
      auditPending(target, {
        inProgress: ["item-02"],
        inReview: [],
        merged: ["item-01"],
        ready: [],
      }),
    ).toBe(false)
  })

  it("lets the run end only after the audit promoted every merged row", () => {
    const merged = summaryOf([{ id: "item-01", status: "merged" }])
    const promoted = summaryOf([{ id: "item-01", status: "done" }])
    expect(Autopilot.roadmapComplete(merged)).toBe(false)
    expect(Autopilot.runShouldEnd(goal(), merged, false)).toBe(false)
    expect(Autopilot.roadmapComplete(promoted)).toBe(true)
    expect(Autopilot.runShouldEnd(goal(), promoted, false)).toBe(true)
    // A pending audit still keeps the run open even with nothing else to do.
    expect(Autopilot.runShouldEnd(goal(), promoted, true)).toBe(false)
  })
})

describe("stepSlots — durable wrapper errors stay non-fatal", () => {
  it("treats an unreadable root as a fresh empty pool", () => {
    const root = path.join(
      os.tmpdir(),
      "nocowboy-slot-pool-missing-root",
      String(Date.now()),
    )
    const gate = clock()
    const plan = stepSlots({
      root,
      width: 1,
      order: ["a"],
      admission: ["a"],
      statuses: { a: "planned" },
      now: gate(),
    })
    expect(plan.active).toEqual(["a"])
    clearSlotPool(root)
  })
})

describe("planSlots ineligible (ADR-025)", () => {
  const at = "2026-01-02T00:00:00.000Z"
  const statuses = { a: "planned", b: "planned", c: "planned" } as const

  it("never grants a slot to an ineligible id", () => {
    const plan = planSlots({
      state: emptySlotPool(4, at),
      order: ["a", "b", "c"],
      admission: ["a", "b", "c"],
      statuses,
      ineligible: ["b"],
      now: at,
    })
    expect(plan.claimed).toEqual(["a", "c"])
    expect(plan.active).toEqual(["a", "c"])
  })

  it("claims nothing when every admissible item is ineligible", () => {
    const plan = planSlots({
      state: emptySlotPool(4, at),
      order: ["a", "b"],
      admission: ["a", "b"],
      statuses,
      ineligible: ["a", "b"],
      now: at,
    })
    expect(plan.claimed).toEqual([])
    expect(plan.free).toBe(4)
  })
})
