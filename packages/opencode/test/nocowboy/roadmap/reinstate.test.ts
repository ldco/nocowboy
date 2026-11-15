// Reinstating rows a mid-plan promotion wrongly completed.
//
// The repair is a command with proof: a row returns to `merged` only when its
// audit passed and its merge commit is in HEAD. The review block is preserved,
// so the next drained audit still owns the promotion.

import { describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { RoadmapFeature } from "../../../src/nocowboy/roadmap/archive"
import { planReinstate } from "../../../src/nocowboy/roadmap/reinstate"
import { applyReinstate, readReinstateInput } from "../../../src/nocowboy/roadmap/reinstate-io"
import { tmpdir } from "../../fixture/fixture"

const SHA = "a".repeat(40)
const OTHER = "b".repeat(40)

const promoted = (id: string, extra: Record<string, unknown> = {}, sha: string = SHA): RoadmapFeature => ({
  id,
  status: "done",
  verify: ["true"],
  review: {
    started_at: "2026-01-01T00:00:00.000Z",
    merged_at: "2026-01-01T00:00:01.000Z",
    merged_sha: sha,
    completed_at: "2026-01-01T00:00:02.000Z",
    audit: { ok: true, at: "2026-01-01T00:00:02.000Z", mode: "completion" as const },
  },
  ...extra,
})

/** A promoted row whose audit ran at `at` — the timestamp a repair window reads. */
const withAudit = (row: RoadmapFeature, at: string): RoadmapFeature => {
  if (!row.review) throw new Error("fixture review is missing")
  return { ...row, review: { ...row.review, audit: { ok: true, at, mode: "completion" } } }
}

const auditedAt = (iso: string, id: string): RoadmapFeature => withAudit(promoted(id), iso)

describe("planReinstate", () => {
  test("restores a done row whose merge is proven in the trunk", () => {
    const plan = planReinstate({
      active: { versions: [], features: [{ id: "keep", status: "planned" }] },
      finished: { versions: [], features: [promoted("a")] },
      inHead: (sha) => sha === SHA,
    })
    expect(plan.restore).toEqual([{ id: "a", mergedSha: SHA }])
    expect(plan.active.features?.map((feature) => feature.id)).toEqual(["keep", "a"])
    expect(plan.active.features?.find((feature) => feature.id === "a")?.status).toBe("merged")
    expect(plan.finished?.features).toEqual([])
    // The evidence is preserved verbatim.
    const restored = plan.active.features?.find((feature) => feature.id === "a")
    expect(restored?.review).toEqual(promoted("a").review)
  })

  test("skips a done row with no passing audit", () => {
    const plan = planReinstate({
      active: { versions: [], features: [] },
      finished: { versions: [], features: [{ ...promoted("a"), review: { started_at: "2026-01-01T00:00:00.000Z", merged_sha: SHA } }] },
      inHead: () => true,
    })
    expect(plan.restore).toEqual([])
    expect(plan.skipped).toEqual([
      { id: "a", reason: "no passing audit verdict — it was not promoted by a completion run" },
    ])
    expect(plan.finished?.features).toHaveLength(1)
  })

  test("skips a row whose merge commit is not in HEAD", () => {
    const plan = planReinstate({
      active: { versions: [], features: [] },
      finished: { versions: [], features: [promoted("a", {}, OTHER)] },
      inHead: (sha) => sha === SHA,
    })
    expect(plan.restore).toEqual([])
    expect(plan.skipped[0]?.reason).toContain("is not in HEAD")
  })

  test("skips a row with no merged_sha", () => {
    const plan = planReinstate({
      active: { versions: [], features: [] },
      finished: { versions: [], features: [promoted("a", { review: { audit: { ok: true } } })] },
      inHead: () => true,
    })
    expect(plan.restore).toEqual([])
    expect(plan.skipped[0]?.reason).toContain("no merged_sha")
  })

  test("never touches a row that is already active, or a non-done archive row", () => {
    const plan = planReinstate({
      active: { versions: [], features: [{ id: "a", status: "merged" }] },
      finished: { versions: [], features: [promoted("a"), { id: "old", status: "abandoned" }] },
      inHead: () => true,
    })
    expect(plan.restore).toEqual([])
    expect(plan.skipped).toEqual([{ id: "a", reason: "already in the active roadmap" }])
    expect((plan.finished?.features ?? []).map((feature) => feature.id)).toEqual(["a", "old"])
  })

  test("an empty plan leaves both files untouched", () => {
    const active = { versions: [], features: [{ id: "keep", status: "planned" }] }
    const plan = planReinstate({ active, finished: { versions: [], features: [] }, inHead: () => true })
    expect(plan.active).toBe(active)
  })
})

describe("planReinstate with an audit window", () => {
  const finished = {
    versions: [],
    features: [
      auditedAt("2026-11-14T15:36:52.099Z", "inside"),
      auditedAt("2026-11-12T09:00:00.000Z", "before"),
      auditedAt("2026-11-15T07:52:38.000Z", "after"),
      withAudit(promoted("no-stamp"), ""),
    ],
  }

  test("restores only the rows whose audit ran inside the window", () => {
    const plan = planReinstate({
      active: { versions: [], features: [] },
      finished,
      inHead: () => true,
      since: "2026-11-14T15:00:00.000Z",
      until: "2026-11-14T16:00:00.000Z",
    })
    expect(plan.restore.map((item) => item.id)).toEqual(["inside"])
    expect(plan.skipped.map((item) => item.id)).toEqual(["before", "after", "no-stamp"])
  })

  test("an open-ended window bounds only the side it names", () => {
    const plan = planReinstate({
      active: { versions: [], features: [] },
      finished,
      inHead: () => true,
      since: "2026-11-14T00:00:00.000Z",
    })
    expect(plan.restore.map((item) => item.id)).toEqual(["inside", "after"])
  })
})

describe("applyReinstate", () => {
  test("writes the split and a second plan is a no-op", async () => {
    await using tmp = await tmpdir({ git: true })
    const docs = path.join(tmp.path, "docs")
    mkdirSync(docs, { recursive: true })
    writeFileSync(
      path.join(docs, "roadmap.json"),
      JSON.stringify({ versions: [{ tag: "v1" }], features: [{ id: "keep", status: "planned" }] }),
    )
    writeFileSync(
      path.join(docs, "roadmap-finished.json"),
      JSON.stringify({ versions: [{ tag: "v0" }], features: [promoted("a")] }),
    )

    const input = readReinstateInput(tmp.path)
    if (!input.active) throw new Error(`readReinstateInput failed: ${input.error ?? "no error"}`)
    const plan = planReinstate({
      active: input.active,
      finished: input.finished,
      inHead: (sha) => sha === SHA,
    })
    const written = applyReinstate({ root: tmp.path, plan })
    expect(written.ok).toBe(true)

    const active = JSON.parse(readFileSync(path.join(docs, "roadmap.json"), "utf-8"))
    expect(active.features.map((feature: any) => feature.status)).toEqual(["planned", "merged"])
    expect(active.versions).toEqual([{ tag: "v1" }])
    const finished = JSON.parse(readFileSync(path.join(docs, "roadmap-finished.json"), "utf-8"))
    expect(finished.features).toEqual([])

    const again = readReinstateInput(tmp.path)
    if (!again.active) throw new Error(`readReinstateInput failed: ${again.error ?? "no error"}`)
    const second = planReinstate({
      active: again.active,
      finished: again.finished,
      inHead: () => true,
    })
    // The row left the archive, so there is nothing left to restore.
    expect(second.restore).toEqual([])
    expect(second.skipped).toEqual([])
    expect(applyReinstate({ root: tmp.path, plan: second }).ok).toBe(true)
  })
})
