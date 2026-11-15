import { describe, expect, it } from "bun:test"
import { preflightNextStep, preflightResumeLines, preflightStateLines } from "@/nocowboy/session/preflight-state"
import type { PreflightStages } from "@/nocowboy/session/preflight-stages"

const stages: PreflightStages = {
  "ui-02": {
    stage: "rejected",
    finding: "FAIL ui-02 [stack-digest] base_image_update_available",
    taskID: "ses_worker_ui02",
  },
}

describe("an approved item whose merge the verifier refused", () => {
  it("is not announced as waiting for a reviewer", () => {
    const text = preflightResumeLines({
      inFlight: ["ui-02", "devops-5-4"],
      queued: [],
      inReview: ["ui-02"],
      width: 8,
      stages,
    }).join("\n")
    expect(text).toContain("ITS WORKER MUST FIX: ui-02 (task_id ses_worker_ui02)")
    expect(text).toContain("Resume the SAME worker with this finding")
    expect(text).toContain("FAIL ui-02 [stack-digest] base_image_update_available")
    // The loop this fixes: a second reviewer on already-approved work.
    expect(text).not.toContain("REVIEW GATE")
    expect(text).not.toContain("resume that reviewer")
  })

  it("is labelled apart from a pending verdict in the state block", () => {
    const lines = preflightStateLines({
      inProgress: [],
      inReview: ["ui-02", "doc-05"],
      merged: [],
      worktrees: [],
      stages: { ...stages, "doc-05": { stage: "reviewing" } },
    })
    expect(lines).toContain("- with the reviewer (in_review): doc-05")
    expect(lines).toContain("- approved but not merged (in_review): ui-02 (approved but NOT merged — needs its worker)")
  })

  it("comes before the generic resume step", () => {
    const step = preflightNextStep({
      insideWorktree: false,
      stuck: [],
      inFlight: ["ui-02", "doc-05"],
      queued: ["gov-04"],
      merged: [],
      width: 8,
      inReview: ["ui-02"],
      stages,
    })
    expect(step).toBe(
      "NEXT STEP: resume the worker of ui-02 with the verifier finding first — the item is approved but not merged, and another review cannot fix it.",
    )
  })
})

describe("without a durable stage the words are the ones that were there", () => {
  it("still names the reviewer for a plain in_review item", () => {
    const text = preflightResumeLines({ inFlight: ["ui-02"], queued: [], inReview: ["ui-02"], width: 8 }).join("\n")
    expect(text).toContain("REVIEW GATE: ui-02 is with the reviewer")
    expect(text).not.toContain("ITS WORKER MUST FIX")
  })
})
