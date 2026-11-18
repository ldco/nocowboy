import { describe, expect, it } from "bun:test"
import path from "path"
import { Autopilot, AUTO_CONTINUE_MAX, STALL_ESCALATE, STALL_STOP } from "@/nocowboy/session/autopilot"
import { autopilotCommand, roadmapCommand } from "@/nocowboy/autopilot/command"
import type { Goal } from "@/nocowboy/session/goal"
import { UNBOUNDED_MAX_TURNS } from "@/nocowboy/session/goal"
import { tmpdir } from "../fixture/fixture"

// ADR-025: a startable feature with no runnable verify cannot be claimed, so a
// scheduling fixture row carries one unless a test is explicitly about that case.
const VERIFIED = [{ type: "cmd", command: "true" }]

const goal: Goal = {
  condition: "all tests pass",
  react: 3,
  maxTurns: 10,
  createdAt: 1_000,
  auto: true,
}

describe("Autopilot.shouldContinue", () => {
  const base = {
    auto: true,
    stopped: true,
    blocked: false,
    continues: 0,
    followupPending: false,
  }

  it("continues an autopilot run when the model stopped without meeting the goal", () => {
    expect(Autopilot.shouldContinue(base)).toBe(true)
  })

  it("never continues a manual goal", () => {
    expect(Autopilot.shouldContinue({ ...base, auto: false })).toBe(false)
  })

  it("does not continue mid-turn (model has not stopped)", () => {
    expect(Autopilot.shouldContinue({ ...base, stopped: false })).toBe(false)
  })

  it("does not override a blocked/errored turn", () => {
    expect(Autopilot.shouldContinue({ ...base, blocked: true })).toBe(false)
    // ADR-015 §3: an open blocking P0 stops the loop before it spends another
    // step on work the human's decision may invalidate.
    expect(Autopilot.shouldContinue({ ...base, blockingEscalation: true })).toBe(false)
    expect(Autopilot.shouldContinue({ ...base, blockingEscalation: false })).toBe(true)
  })

  it("does not pile up when a newer prompt is already queued", () => {
    expect(Autopilot.shouldContinue({ ...base, followupPending: true })).toBe(false)
  })

  it("stops at the per-turn cap", () => {
    expect(Autopilot.shouldContinue({ ...base, continues: AUTO_CONTINUE_MAX - 1 })).toBe(true)
    expect(Autopilot.shouldContinue({ ...base, continues: AUTO_CONTINUE_MAX })).toBe(false)
    expect(Autopilot.shouldContinue({ ...base, continues: 2, max: 2 })).toBe(false)
    expect(Autopilot.shouldContinue({ ...base, continues: 1, max: 2 })).toBe(true)
  })

  it("has no cap when the goal is unbounded", () => {
    expect(Autopilot.shouldContinue({ ...base, continues: 10_000, max: UNBOUNDED_MAX_TURNS })).toBe(true)
  })

  it("stops when the budget is zero", () => {
    expect(Autopilot.shouldContinue({ ...base, continues: 0, max: 0 })).toBe(false)
  })
})

describe("Autopilot.staleBuildStop", () => {
  it("stops an autonomous run when the executable was replaced", () => {
    const result = Autopilot.staleBuildStop({ stale: "This server is running build 1.19.1", auto: true })
    expect(result.stop).toBe(true)
    expect(result.text).toContain("Restart the harness")
    expect(result.text).toContain("Do not merge with raw git")
  })

  it("never stops a manual session or a fresh process", () => {
    expect(Autopilot.staleBuildStop({ stale: "stale", auto: false }).stop).toBe(false)
    expect(Autopilot.staleBuildStop({ stale: undefined, auto: true }).stop).toBe(false)
  })
})

describe("Autopilot.remediationInstruction", () => {
  it("repeats the ordered repair sequence with the exact evidence", () => {
    const text = Autopilot.remediationInstruction([
      {
        id: "item-1",
        agents: ["architect", "worker", "reviewer"],
        reason: "FAIL item-1",
        attempts: 1,
        failed: [{ type: "cmd", target: "pnpm test" }],
      },
    ])
    expect(text).toContain("REMEDIATION REQUIRED")
    expect(text).toContain("architect")
    expect(text).toContain("worker")
    expect(text).toContain("reviewer")
    expect(text).toContain("pnpm test")
    expect(text).toContain("Do not start a new batch")
  })

  it("is silent when nothing failed", () => {
    expect(Autopilot.remediationInstruction([])).toBe("")
  })
})

describe("autopilotCommand", () => {
  it("is a built-in conductor command that runs under the auto agent", () => {
    const cmd = autopilotCommand()
    expect(cmd.name).toBe("autopilot")
    expect(cmd.agent).toBe("auto")
    expect(cmd.template).toContain("$ARGUMENTS")
    expect(cmd.template).toContain('task(subagent_type: "worker"')
    expect(cmd.template).toContain('task(subagent_type: "reviewer"')
    expect(cmd.hints).toContain("$ARGUMENTS")
  })

  it("enforces the reviewer gate: feature + tests + an up-to-date roadmap before the next item", () => {
    const template = autopilotCommand().template as string
    // The gate is explicit: an item is finished only when its reviewer passes
    // and its merge lands; `done` waits for completion-audit.
    expect(template).toContain("A stage is NOT finished")
    expect(template).toContain("An item is finished when its reviewer passes and its merge lands")
    // The reviewer must confirm the roadmap is current, not just the code.
    expect(template).toContain("the roadmap is up to date for it")
    expect(template).toContain("bun run scripts/verify-roadmap.ts")
    // It must prove the tests actually run, and never mark done on its own.
    expect(template).toContain("the tests that prove it actually pass")
    expect(template).toContain("Do not mark `done` —")
    // Never ask the human to continue.
    expect(template).toContain("end a turn by asking the user to continue")
    // The conductor records the verdict; the harness owns the merge.
    expect(template).toContain('worktree(action="approve"')
  })

  it("forbids improvising around a stale harness or a refused lifecycle tool", () => {
    const template = autopilotCommand().template as string
    expect(template).toContain("Stale harness — stop, never improvise")
    expect(template).toContain("The harness's `finish` (triggered by `worktree(action=\"approve\")`) is the ONLY")
  })

  it("dispatches a roadmap batch in ONE message so the workers really run in parallel", () => {
    const template = autopilotCommand().template as string
    // The parallel design is only real if the conductor emits all worker
    // calls into one assistant message (same-message tool calls run
    // concurrently). The old protocol said "wait for its report", which is
    // exactly the sequential behaviour this run must not fall back to.
    const flat = template.replace(/\s+/g, " ")
    expect(flat).toContain("Dispatch all workers in ONE message")
    expect(flat).toContain("same assistant message")
    expect(flat).toContain("Do NOT launch one worker, wait for its report")
    // Per-item pipeline: a finished worker is reviewed at once; the batch is a
    // width cap, never a review barrier. The old "review the whole batch"
    // wording is gone (it was a dispatch instruction read as a joint review).
    expect(flat).toContain("Review each item as soon as its worker finishes")
    expect(flat).toContain("never wait for the batch")
    expect(flat).not.toContain("Review the whole batch in ONE message")
    expect(flat).toContain("Never merge two items concurrently")
    expect(template).not.toContain("One stage per turn")
    // Default width is part of the protocol, not an optional footnote.
    expect(template).toContain("default 8")
  })

  it("takes the harness-chosen batch instead of deciding independence itself", () => {
    const template = autopilotCommand().template as string
    const flat = template.replace(/\s+/g, " ")
    // The batch comes from the depends_on graph in the harness; the conductor
    // must not re-derive readiness from a heuristic (that heuristic is what
    // turned every "parallel" run into a sequential one and made it abort the
    // worktrees it had been given).
    expect(flat).toContain("The harness chooses the claims")
    expect(flat).toContain("depends_on")
    expect(flat).toContain("never abort a prepared worktree")
    expect(flat).not.toContain("Pick up to W ready items")
    expect(flat).not.toContain("Take the highest-priority")
  })

  it("dispatches whole items only: a partial delivery is a fail, and re-reviews are scoped", () => {
    const template = autopilotCommand().template as string
    const flat = template.replace(/\s+/g, " ")
    // Splitting an item into "stage 1 of 2" doubled the worker count in the
    // 2026-10-26 run and made every second worker re-read the whole project.
    expect(flat).toContain("Pass the WHOLE item, never a stage")
    expect(flat).toContain("partial delivery is a FAIL")
    expect(flat).toContain("Never start a second worker for the other half of an item")
    // A re-review resumes the same reviewer with its own findings plus the diff
    // instead of paying for a second full audit.
    expect(flat).toContain("resume the SAME reviewer with `task_id`")
    expect(flat).toContain("Two review cycles per item is the budget")
  })

  it("merges a batch through the queue: one stack verification, roadmap order, no per-item finish", () => {
    const template = autopilotCommand().template as string
    const flat = template.replace(/\s+/g, " ")
    // The queue is the default merge path: the whole approved batch is one
    // rebase stack verified once, bisected on red, and merged in roadmap order.
    expect(flat).toContain("orders the batch by roadmap order")
    expect(flat).toContain("verifies it ONCE with the items' own `verify` directives")
    expect(flat).toContain("prefix-bisected")
    expect(flat).toContain("Merges are serial, in roadmap order, as one verified stack")
    // The old per-item protocol is gone: it re-ran the verifier per merge and
    // never checked the batch as a stack.
    expect(flat).not.toContain("merges one APPROVED item at a time in verdict order")
    expect(flat).not.toContain("never `finish` two items at once")
  })

  it("never tells the conductor to block an in-flight merge on the audit (no deadlock)", () => {
    const template = autopilotCommand().template as string
    // The audit runs only when nothing is in_progress; if the prompt also forbade
    // merging an in-flight item, the roadmap could never drain to that state.
    expect(template).toContain("never **merging** one already in flight")
    expect(template).not.toContain("second parallel branch")
  })

  it("walls the run off the backlog: the roadmap file is the only scope", () => {
    const template = autopilotCommand().template as string
    const flat = template.replace(/\s+/g, " ")
    // The backlog is a triage parking lot, not a queue. A run that imports or
    // promotes ideas changes its own armed target and never terminates.
    expect(flat).toContain("Scope — the roadmap, never the backlog")
    expect(flat).toContain("docs/backlog/**` is a **triage parking lot**")
    expect(flat).toContain("Never in this run: import it")
    expect(flat).toContain("When that file has no actionable items the run is complete")
  })

  it("resumes interrupted work instead of taking the next item", () => {
    const template = autopilotCommand().template as string
    const flat = template.replace(/\s+/g, " ")
    // A process can die mid-item; the restart must continue it. The four
    // durable signals (worktree, in_progress row, git state, task progress)
    // are named so the conductor checks them before any new dispatch.
    expect(flat).toContain("Resume first")
    expect(flat).toContain('worktree(action="status")')
    expect(flat).toContain("git status --short")
    expect(flat).toContain("nutausik_task_progress")
    expect(flat).toContain("Never start a new roadmap item while an `in_progress` item")
    // And every turn acts instead of narrating.
    expect(flat).toContain("Act, do not narrate")
    expect(flat).toContain("Every turn starts with a tool call")
  })

  it("registers the finish-the-roadmap target as a separate command", () => {
    const cmd = roadmapCommand()
    expect(cmd.name).toBe("roadmap")
    expect(cmd.agent).toBe("auto")
    expect(cmd.template).toContain("$ARGUMENTS")
    expect(cmd.hints).toContain("$ARGUMENTS")
  })
})

describe("Autopilot.isolationInstruction", () => {
  const info = { id: "item-1", directory: "/repo/.nocowboy/worktrees/item-1", branch: "task/item-1", base: "main" }

  it("names the exact worktree and mandates directory + finish-before-done", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 1,
      inProgress: ["item-1"],
      worktrees: [info],
    })
    expect(text).toContain("ISOLATED TASK WORKTREES")
    expect(text).toContain('directory="/repo/.nocowboy/worktrees/item-1"')
    expect(text).toContain('branch="task/item-1"')
    expect(text).toContain("directory=")
    expect(text).toContain('worktree(action="approve", id="<item>")')
    expect(text).toContain("the harness runs finish")
    expect(text).toContain('worktree(action="review"')
    expect(text).toContain("moves the item to merged, never done")
    expect(text).toContain("Sequential run: approve this item")
  })

  it("tells a parallel run to dispatch its batch in one message and merge serially", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 4,
      inProgress: [],
      worktrees: [
        info,
        { id: "item-2", directory: "/repo/.nocowboy/worktrees/item-2", branch: "task/item-2" },
      ],
    })
    expect(text).toContain("SLOT POOL (width 4)")
    expect(text).toContain("ONE assistant message")
    expect(text).toContain("run concurrently")
    // Reviews start per item as workers finish; merges are ordered by the queue.
    expect(text).toContain("Review each item as soon as its worker finishes")
    expect(text).toContain("not an integration review")
    expect(text).not.toContain("Sequential run")
  })

  it("keeps the in-flight worktree paths when completion-audit is pending", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 4,
      inProgress: ["item-1"],
      worktrees: [info],
      auditDue: true,
    })
    // The directories must survive the pending audit: an in-flight worker still
    // has to be reviewed and merged before the harness can audit.
    expect(text).toContain('directory="/repo/.nocowboy/worktrees/item-1"')
    expect(text).toContain("COMPLETION AUDIT IS PENDING")
    expect(text).toContain("do not start new items or worktrees")
    // A pending audit must never carry the dispatch imperative: the in-flight
    // workers already ran, and a second worker would edit the same worktree.
    expect(text).not.toContain("launch one worker")
    expect(text).toContain("Review the existing worker results")
    expect(text).toContain("never launch a second worker")
  })

  it("says isolation is off instead of pretending", () => {
    const text = Autopilot.isolationInstruction({ enabled: false, parallel: 1, inProgress: [], worktrees: [] })
    expect(text).toContain("ISOLATION OFF")
    expect(text).toContain("without isolation this run is sequential")
    expect(text).not.toContain("ISOLATED TASK WORKTREES")
  })

  it("degrades honestly when the harness could not create a worktree", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 1,
      inProgress: [],
      worktrees: [],
      error: "not a git repository",
    })
    expect(text).toContain("ISOLATED WORKTREE UNAVAILABLE")
    expect(text).toContain("not a git repository")
    expect(text).toContain("Do not fake isolation")
  })

  it("recognises a session that is already inside a task worktree", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 1,
      inProgress: ["item-1"],
      worktrees: [],
      inside: true,
    })
    expect(text).toContain("already runs inside an isolated task worktree")
    expect(text).toContain("do not create a nested worktree")
  })

  it("warns when the trunk holds code changes that isolation would strand", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 1,
      inProgress: ["item-1"],
      worktrees: [info],
      dirty: ["packages/app/src/main.ts", "README.md"],
    })
    expect(text).toContain("WARNING: the main workspace has uncommitted changes")
    expect(text).toContain("packages/app/src/main.ts")
    expect(text).toContain("finish refuses to merge over them")
    // The human's WIP must never be relocated/committed by the conductor.
    expect(text).toContain("Do NOT move, stash, revert or commit changes you did not make yourself")
    expect(text).toContain("move only those into the item worktree")
    expect(text).toContain("stop and report the blocking files")
  })

  it("allows parallel workers and still serialises merges", () => {
    const text = Autopilot.isolationInstruction({
      enabled: true,
      parallel: 3,
      inProgress: [],
      worktrees: [info],
    })
    expect(text).toContain("SLOT POOL (width 3)")
    expect(text).toContain("each item's verdict and merge are independent")
    // Same-message foreground calls are the mechanism; background subagents
    // are an experimental flag and cannot be the default way to parallelise.
    expect(text).toContain("same message run concurrently")
    expect(text).not.toContain("background workers")
  })
})

describe("Autopilot.runShouldEnd", () => {
  const summary = (over: Partial<Autopilot.RoadmapSummary>) => ({
    hasFeatures: true,
    inProgress: [] as string[],
    inReview: [] as string[],
    merged: [] as string[],
    remaining: [] as string[],
    actionable: [] as string[],
    ready: [] as string[],
    done: 10,
    total: 10,
    blocked: [] as string[],
    blockedUnmet: {} as Record<string, string[]>,
    unblock: [] as string[],
    ...over,
  })

  it("ends a roadmap run only when it is complete AND the audit is not due", () => {
    expect(Autopilot.runShouldEnd({ ...goal, roadmap: true }, summary({}), false)).toBe(true)
    // The exact hole: the last item merged, the whole-roadmap audit is still
    // pending — the run must NOT be declared complete.
    expect(Autopilot.runShouldEnd({ ...goal, roadmap: true }, summary({}), true)).toBe(false)
  })

  it("keeps running while items remain actionable or in progress", () => {
    expect(Autopilot.runShouldEnd({ ...goal, roadmap: true }, summary({ actionable: ["b"] }), false)).toBe(false)
    expect(Autopilot.runShouldEnd({ ...goal, roadmap: true }, summary({ inProgress: ["b"], actionable: ["b"] }), false)).toBe(false)
  })

  it("keeps a roadmap run alive while a blocked item is unresolved", () => {
    expect(Autopilot.runShouldEnd({ ...goal, roadmap: true }, summary({ blocked: ["b"] }), false)).toBe(false)
  })

  it("never ends a non-roadmap run from the roadmap gate", () => {
    expect(Autopilot.runShouldEnd({ ...goal, roadmap: false }, summary({}), false)).toBe(false)
  })
})

describe("Autopilot.auditInstruction", () => {
  it("blocks the next stage with a mandatory whole-roadmap audit", () => {
    const text = Autopilot.auditInstruction({ pending: true, merged: 2 })
    expect(text).toContain("POST-MERGE AUDIT REQUIRED")
    expect(text).toContain('completion_audit(action="run")')
    expect(text).toContain("2 merge(s)")
    expect(text).toContain("before you start a new worktree")
  })

  it("tells the conductor to move merged work to review before auditing", () => {
    const text = Autopilot.auditInstruction({ pending: true, inProgress: ["item-1"] })
    expect(text).toContain("still in_progress")
    expect(text).toContain("moves only approved merged work to merged")
    expect(text).toContain("never an unmerged item")
  })

  it("does not pretend to re-run a failed audit at an unchanged HEAD", () => {
    const text = Autopilot.auditInstruction({ pending: true, manual: true })
    expect(text).toContain("harness will not re-run it unchanged")
    expect(text).toContain("completion_audit")
  })

  it("reports a harness-run audit pass and failure", () => {
    expect(Autopilot.auditPassedText({ done: 201, total: 201, durationMs: 12_000 })).toContain(
      "COMPLETION AUDIT PASSED — 201/201",
    )
    const failed = Autopilot.auditFailedText({ done: 201, total: 201, output: "boom\n" })
    expect(failed).toContain("COMPLETION AUDIT FAILED")
    expect(failed).toContain("boom")
  })

  it("is empty when no audit is due", () => {
    expect(Autopilot.auditInstruction({ pending: false })).toBe("")
  })

  it("replaces the next-item instruction while the audit is due", () => {
    const text = Autopilot.stageInstruction([], 1, true)
    expect(text).toContain("merged work is waiting for completion-audit")
    // The audit is part of the cycle: the instruction must say it runs
    // automatically, not hand it to the conductor as a "pending" step.
    expect(text).toContain("runs automatically")
    expect(text).not.toContain("audit is pending")
    expect(text).toContain("do NOT start a new worktree")
    expect(text).not.toContain("Start the next planned item")
  })

  it("carries the audit block in the continuation", () => {
    const { part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal: { ...goal, roadmap: true },
      previous: { agent: "auto", model: { providerID: "test", modelID: "m" } as never, tools: undefined },
      auditDue: true,
      audit: Autopilot.auditInstruction({ pending: true, merged: 1 }),
    })
    expect(part.text).toContain("POST-MERGE AUDIT REQUIRED")
    expect(part.text).toContain("completion_audit")
  })
})

describe("Autopilot.stallAction", () => {
  it("does not count when no stage is in progress", () => {
    expect(Autopilot.stallAction({ key: "" })).toEqual({ action: "continue", count: 0 })
    expect(Autopilot.stallAction({ key: "", previous: { key: "x", count: 9 } })).toEqual({
      action: "continue",
      count: 0,
    })
  })

  it("counts consecutive continuations on the same stage", () => {
    expect(Autopilot.stallAction({ key: "a", previous: { key: "a", count: 1 } }).count).toBe(2)
    expect(Autopilot.stallAction({ key: "a", previous: { key: "b", count: 5 } }).count).toBe(1)
  })

  it("escalates then stops as the stage stays unchanged", () => {
    expect(Autopilot.stallAction({ key: "a", previous: { key: "a", count: STALL_ESCALATE - 1 } }).action).toBe("escalate")
    expect(Autopilot.stallAction({ key: "a", previous: { key: "a", count: STALL_STOP - 1 } }).action).toBe("stop")
  })

  it("carries the isolation protocol into the continuation", () => {
    const { part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal: { ...goal, roadmap: true },
      previous: { agent: "worker", model: { providerID: "test", modelID: "m" } as never, tools: undefined },
      inProgress: ["item-1"],
      parallel: 2,
      isolation: "ISOLATED TASK WORKTREES (mandatory):\n- item-1: directory=\"/tmp/wt/item-1\"",
    })
    expect(part.text).toContain("ISOLATED TASK WORKTREES")
    expect(part.text).toContain("/tmp/wt/item-1")
    expect(part.text).toContain("keeps up to 2 independent items in flight")
    expect(part.text).toContain("ONE assistant message")
  })

  it("carries the stall warning into the continuation when escalating", () => {
    const { part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal,
      previous: { agent: "worker", model: { providerID: "test", modelID: "m" } as never, tools: undefined },
      inProgress: ["a"],
      escalate: true,
    })
    expect(part.text).toContain("STALL WARNING")
    expect(part.text).toContain("/goal clear")
  })
})

describe("Autopilot.scopeInstruction / resumeInstruction", () => {
  it("names the roadmap as the only scope and the backlog as out of scope", () => {
    const text = Autopilot.scopeInstruction()
    expect(text).toContain("docs/roadmap.json")
    expect(text).toContain("triage parking lot")
    expect(text).toContain("never import, promote, plan or implement a backlog item")
  })

  it("lists the durable signals of interrupted work", () => {
    const text = Autopilot.resumeInstruction()
    expect(text).toContain('worktree(action="status")')
    expect(text).toContain("in_progress")
    expect(text).toContain("git status --short")
    expect(text).toContain("nutausik_task_progress")
    // A review in flight is unfinished work, not a free slot.
    expect(text).toContain("in_review")
    expect(text).toContain("Never start a new roadmap item")
  })

  it("is carried only by a roadmap run's continuation", () => {
    const roadmap = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal: { ...goal, roadmap: true },
      previous: { agent: "auto", model: { providerID: "test", modelID: "m" } as never, tools: undefined },
      inProgress: [],
      roadmap: true,
    })
    expect(roadmap.part.text).toContain("SCOPE: only features that are in docs/roadmap.json")
    expect(roadmap.part.text).toContain("RESUME FIRST")

    const custom = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal,
      previous: { agent: "auto", model: { providerID: "test", modelID: "m" } as never, tools: undefined },
    })
    expect(custom.part.text).not.toContain("SCOPE: only features")
    expect(custom.part.text).not.toContain("RESUME FIRST")
  })
})

describe("Autopilot.continuationText stuck-review gate", () => {
  it("blocks the continuation on a spent review budget instead of starting a batch", () => {
    const text = Autopilot.continuationText({
      condition: "x",
      turn: 3,
      maxTurns: 20,
      stuckReviews: [{ item: "review-x", agent: "reviewer", attempts: 3, max: 3 }],
    })
    expect(text).toContain("BLOCKED — subagent retry budget exhausted")
    expect(text).toContain("review-x: reviewer interrupted 3/3 times")
    expect(text).toContain("NEXT STEP: unblock review-x first")
    expect(text).not.toContain("Start the next batch")
    expect(text).not.toContain("Start the next planned item")
  })

  it("names an open review without forbidding the batch", () => {
    const text = Autopilot.continuationText({
      condition: "x",
      turn: 3,
      maxTurns: 20,
      inReview: ["review-x"],
    })
    expect(text).toContain("REVIEW GATE: review-x is with the reviewer")
    expect(text).toContain("Start the next planned item")
  })

  it("keeps the plain next-stage instruction when nothing is stuck", () => {
    const text = Autopilot.continuationText({ condition: "x", turn: 3, maxTurns: 20 })
    expect(text).toContain("No roadmap item is in progress. Start the next planned item")
    expect(text).not.toContain("BLOCKED — subagent retry budget exhausted")
    expect(text).not.toContain("REVIEW GATE")
  })
})

describe("Autopilot.buildContinuation", () => {
  const previous = {
    agent: "worker",
    model: { providerID: "test", modelID: "test-model" } as never,
    tools: { read: true },
  }

  it("builds a synthetic user message that carries the goal", () => {
    const { info, part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal,
      previous,
      now: 4242,
    })

    expect(info.role).toBe("user")
    expect(info.sessionID).toBe("ses_auto" as never)
    expect(info.agent).toBe("worker")
    expect(info.model).toEqual(previous.model)
    expect(info.time.created).toBe(4242)
    expect(info.id.startsWith("msg")).toBe(true)

    expect(part.type).toBe("text")
    expect(part.synthetic).toBe(true)
    expect(part.messageID).toBe(info.id)
    expect(part.text).toContain("all tests pass")
    expect(part.text).toContain("<autopilot-continue")
    expect(part.text).toContain("3/10")
    // Every harness continuation carries the deterministic stage gate.
    expect(part.text).toContain("No roadmap item is in progress")
  })

  it("tells the run to finish the in-progress stage before starting another", () => {
    const { part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal,
      previous,
      inProgress: ["goal-agent", "goal-headless"],
    })
    expect(part.text).toContain("A stage is still in progress")
    expect(part.text).toContain("goal-agent, goal-headless")
    expect(part.text).toContain("Do NOT start another roadmap item")
  })
})

describe("Autopilot stage gate", () => {
  it("computes in-progress ids from a roadmap", () => {
    expect(
      Autopilot.roadmapSummaryFrom({
        features: [
          { id: "a", status: "in_progress" },
          { id: "b", status: "done" },
          { id: "c", status: "in_progress" },
          { status: "in_progress" },
        ],
      }).inProgress,
    ).toEqual(["a", "c"])
  })

  it("returns no ids for a missing or malformed roadmap", () => {
    expect(Autopilot.roadmapSummaryFrom(undefined).inProgress).toEqual([])
    expect(Autopilot.roadmapSummaryFrom({}).inProgress).toEqual([])
    expect(Autopilot.roadmapSummaryFrom({ features: "nope" }).inProgress).toEqual([])
  })

  it("reads the in-progress stage from docs/roadmap.json", async () => {
    await using tmp = await tmpdir({
      init: async (dir) => {
        await Bun.write(
          path.join(dir, "docs", "roadmap.json"),
          JSON.stringify({ features: [{ id: "x", status: "in_progress" }, { id: "y", status: "planned" }] }),
        )
      },
    })
    expect((await Autopilot.readRoadmap(tmp.path)).inProgress).toEqual(["x"])
  })

  it("degrades to no in-progress stage when the roadmap is absent", async () => {
    await using tmp = await tmpdir()
    expect((await Autopilot.readRoadmap(tmp.path)).inProgress).toEqual([])
  })

  it("summarises a roadmap into in-progress, remaining and actionable ids", () => {
    expect(
      Autopilot.roadmapSummaryFrom({
        features: [
          { id: "a", status: "done" },
          { id: "b", status: "in_progress", verify: VERIFIED },
          { id: "c", status: "planned", verify: VERIFIED },
          { id: "d", status: "blocked" },
        ],
      }),
    ).toEqual({
      hasFeatures: true,
      inProgress: ["b"],
      inReview: [],
      merged: [],
      remaining: ["b", "c", "d"],
      actionable: ["b", "c"],
      ready: ["b", "c"],
      done: 1,
      total: 4,
      blocked: ["d"],
      blockedUnmet: { d: [] },
      unblock: [],
      remediations: [],
      order: ["a", "b", "c", "d"],
      satisfied: ["a"],
      statuses: { a: "done", b: "in_progress", c: "planned", d: "blocked" },
    })
  })

  it("ignores an unknown status instead of starting it, like blocked", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned" },
        { id: "typo", status: "mystery-status" },
        { id: "missing" },
        { id: "blocked", status: "blocked" },
      ],
    })

    // Corrupt statuses are not work the run may start. They stay in `remaining`
    // (nothing is silently deleted) but never enter actionable/ready/batch.
    expect(summary.remaining).toEqual(["a", "typo", "missing", "blocked"])
    expect(summary.actionable).toEqual(["a"])
    expect(summary.ready).toEqual(["a"])
    expect(summary.blocked).toEqual(["blocked"])
    // A blocked item gates the queue: no unrelated work starts while it is open.
    expect(Autopilot.batch(summary, 4)).toEqual([])
    expect(Autopilot.roadmapComplete(summary)).toBe(false)
    expect(Autopilot.roadmapComplete(Autopilot.roadmapSummaryFrom({
      features: [{ id: "typo", status: "mystery-status" }],
    }))).toBe(true)
  })

  it("treats in_review as counted pending work, never as done or startable", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "done" },
        { id: "b", status: "in_review" },
        { id: "c", status: "planned" },
      ],
    })

    expect(summary.inReview).toEqual(["b"])
    expect(summary.actionable).toEqual(["c"])
    expect(summary.ready).toEqual(["c"])
    // Not complete while the audit has not accepted b.
    expect(Autopilot.roadmapComplete(summary)).toBe(false)
    // The current stage is the review gate, not c.
    expect(Autopilot.currentStage(summary)).toBe("b")
    expect(Autopilot.actionItems(summary)).toEqual([
      { id: "b", status: "in_review" },
      { id: "c", status: "pending" },
    ])
  })

  it("marks escalated blockers and keeps the machine frontier moving (ADR-024)", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned", verify: VERIFIED },
        {
          id: "b",
          status: "blocked",
          remediation: { kind: "machine", attempts: 3, escalation_pending: { kind: "machine", severity: "P1", at: "x" } },
        },
      ],
    })

    expect(summary.blocked).toEqual(["b"])
    expect(summary.escalated).toEqual(["b"])
    // A human owes the next move on b, but that must not freeze a.
    expect(Autopilot.batch(summary, 4)).toEqual(["a"])
    expect(Autopilot.humanBlockedStop(summary).stop).toBe(false)
  })

  it("gates the queue on a blocked item that is not escalated", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned" },
        { id: "b", status: "blocked" },
      ],
    })
    expect(summary.escalated ?? []).toEqual([])
    expect(Autopilot.batch(summary, 4)).toEqual([])
  })

  it("stops as human-blocked only when nothing machine-workable remains", () => {
    const onlyEscalated = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "done" },
        {
          id: "b",
          status: "blocked",
          remediation: { kind: "human", attempts: 1, escalation_pending: { kind: "human", severity: "P0", at: "x" } },
        },
      ],
    })
    const verdict = Autopilot.humanBlockedStop(onlyEscalated)
    expect(verdict.stop).toBe(true)
    expect(verdict.items).toEqual(["b"])
    expect(verdict.text).toContain("need a human")
    // The roadmap is never "complete" while an escalated item is unfinished.
    expect(Autopilot.roadmapComplete(onlyEscalated)).toBe(false)

    // Escalated + a stamped escalation is still the same human-waiting state.
    const stamped = Autopilot.roadmapSummaryFrom({
      features: [
        {
          id: "b",
          status: "blocked",
          remediation: { kind: "human", attempts: 1, escalated_at: "x" },
        },
      ],
    })
    expect(Autopilot.humanBlockedStop(stamped).stop).toBe(true)
  })

  it("never reports the run complete while an escalated item is unfinished", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "done" },
        {
          id: "b",
          status: "blocked",
          remediation: { kind: "human", attempts: 1, escalated_at: "x" },
        },
      ],
    })
    const roadmapGoal: Goal = { ...goal, roadmap: true }
    // The human-blocked stop is a distinct outcome: it never clears the goal as
    // "complete", so a resume cannot claim the roadmap is done.
    expect(Autopilot.runShouldEnd(roadmapGoal, summary, false)).toBe(false)
    expect(Autopilot.humanBlockedStop(summary).stop).toBe(true)
  })

  it("explains escalated blockers without telling the conductor to idle", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned" },
        {
          id: "b",
          status: "blocked",
          remediation: { kind: "human", attempts: 1, escalation_pending: { kind: "human", severity: "P0", at: "x" } },
        },
      ],
    })
    const text = Autopilot.blockedInstruction(summary)
    expect(text).toContain("ESCALATED")
    expect(text).toContain("continue the rest of the roadmap")
    expect(text).not.toContain("Do NOT start unrelated planned work")
  })

  it("completes only after a reviewed item has been promoted to done", () => {
    const reviewed = Autopilot.roadmapSummaryFrom({
      features: [{ id: "a", status: "done" }, { id: "b", status: "in_review" }],
    })
    expect(Autopilot.roadmapComplete(reviewed)).toBe(false)

    const completed = Autopilot.roadmapSummaryFrom({
      features: [{ id: "a", status: "done" }, { id: "b", status: "done" }],
    })
    expect(completed.inReview).toEqual([])
    expect(Autopilot.roadmapComplete(completed)).toBe(true)
  })

  it("treats abandoned as terminal, so an abandoned item never blocks completion", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "done" },
        { id: "abandoned-one", status: "abandoned" },
      ],
    })
    // remaining still lists it (not done), but it is not work to do.
    expect(summary.remaining).toEqual(["abandoned-one"])
    expect(summary.actionable).toEqual([])
    expect(Autopilot.roadmapComplete(summary)).toBe(true)
  })

  it("is complete only when a readable roadmap has no actionable items left", () => {
    expect(Autopilot.roadmapComplete(Autopilot.roadmapSummaryFrom({ features: [] }))).toBe(false)
    expect(Autopilot.roadmapComplete(Autopilot.roadmapSummaryFrom(undefined))).toBe(false)
    expect(
      Autopilot.roadmapComplete(
        Autopilot.roadmapSummaryFrom({ features: [{ id: "a", status: "done" }, { id: "b", status: "planned" }] }),
      ),
    ).toBe(false)
    // Blocked is unresolved critical work, NOT archived history: a plan with a
    // blocked item is not complete even when every other item is done/abandoned.
    expect(
      Autopilot.roadmapComplete(
        Autopilot.roadmapSummaryFrom({
          features: [
            { id: "a", status: "done" },
            { id: "b", status: "blocked" },
            { id: "c", status: "abandoned" },
          ],
        }),
      ),
    ).toBe(false)
  })

  it("reads the summary from docs/roadmap.json", async () => {
    await using tmp = await tmpdir({
      init: async (dir) => {
        await Bun.write(
          path.join(dir, "docs", "roadmap.json"),
          JSON.stringify({ features: [{ id: "x", status: "in_progress", verify: VERIFIED }, { id: "y", status: "done" }] }),
        )
      },
    })
    expect(await Autopilot.readRoadmap(tmp.path)).toEqual({
      hasFeatures: true,
      inProgress: ["x"],
      inReview: [],
      merged: [],
      remaining: ["x"],
      actionable: ["x"],
      ready: ["x"],
      done: 1,
      total: 2,
      blocked: [],
      blockedUnmet: {},
      unblock: [],
      remediations: [],
      order: ["x", "y"],
      satisfied: ["y"],
      statuses: { x: "in_progress", y: "done" },
    })
    // Not complete while x is actionable.
    expect(Autopilot.roadmapComplete(await Autopilot.readRoadmap(tmp.path))).toBe(false)
  })

  it("degrades to an empty summary when the roadmap is absent", async () => {
    await using tmp = await tmpdir()
    expect(await Autopilot.readRoadmap(tmp.path)).toEqual({
      hasFeatures: false,
      inProgress: [],
      inReview: [],
      merged: [],
      remaining: [],
      actionable: [],
      ready: [],
      done: 0,
      total: 0,
      blocked: [],
      blockedUnmet: {},
      unblock: [],
      remediations: [],
      order: [],
      satisfied: [],
    })
  })

  it("skips the LLM judge for a roadmap goal only while the roadmap is readable", () => {
    const readable = Autopilot.roadmapSummaryFrom({ features: [{ id: "a", status: "planned" }] })
    expect(Autopilot.judgeRequired(true, readable)).toBe(false)
    expect(Autopilot.judgeRequired(false, readable)).toBe(true)
    // No readable roadmap -> fall back to the judge even for a roadmap goal.
    expect(Autopilot.judgeRequired(true, Autopilot.roadmapSummaryFrom(undefined))).toBe(true)
  })
})

describe("Autopilot roadmap batch", () => {
  it("treats a removed item as terminal, so it never blocks completion or provisions a worktree", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "done" },
        { id: "gone", status: "removed" },
      ],
    })
    expect(summary.actionable).toEqual([])
    expect(summary.ready).toEqual([])
    expect(Autopilot.batch(summary, 4)).toEqual([])
    expect(Autopilot.roadmapComplete(summary)).toBe(true)
    // The phantom item must not reappear in the live indicator either.
    expect(Autopilot.currentStage(summary)).toBeUndefined()
    expect(Autopilot.actionItems(summary)).toEqual([])
  })

  it("starts only items whose depends_on are all done", () => {
    expect(
      Autopilot.batch(
        Autopilot.roadmapSummaryFrom({
          features: [
            { id: "a", status: "planned", depends_on: [], verify: VERIFIED },
            { id: "b", status: "planned", depends_on: ["a"], verify: VERIFIED },
            { id: "c", status: "planned", depends_on: ["a", "b"], verify: VERIFIED },
          ],
        }),
        4,
      ),
    ).toEqual(["a"])
  })

  it("widens the batch as the dependencies complete", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "base", status: "done" },
        { id: "a", status: "planned", depends_on: ["base"], verify: VERIFIED },
        { id: "b", status: "planned", depends_on: ["base"], verify: VERIFIED },
        { id: "c", status: "planned", depends_on: ["base"], verify: VERIFIED },
      ],
    })
    expect(summary.ready).toEqual(["a", "b", "c"])
    expect(Autopilot.batch(summary, 2)).toEqual(["a", "b"])
    expect(Autopilot.batch(summary, 4)).toEqual(["a", "b", "c"])
  })

  it("accepts the dependsOn spelling used by the story schema", () => {
    expect(
      Autopilot.batch(
        Autopilot.roadmapSummaryFrom({
          features: [
            { id: "a", status: "done" },
            { id: "b", status: "planned", dependsOn: ["a"], verify: VERIFIED },
            { id: "c", status: "planned", dependsOn: ["a"], verify: VERIFIED },
          ],
        }),
        4,
      ),
    ).toEqual(["b", "c"])
  })

  it("does not offer a dependent while its prerequisite is blocked", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "base", status: "blocked" },
        { id: "after", status: "planned", depends_on: ["base"] },
        { id: "other", status: "planned" },
      ],
    })
    expect(summary.ready).toEqual(["other"])
    // A blocked prerequisite gates the queue: the dependent is not offered, and
    // neither is unrelated work until the block is resolved.
    expect(Autopilot.batch(summary, 4)).toEqual([])
  })

  it("works the ready dependency that unblocks a blocked item, and nothing else", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "root", status: "planned", verify: VERIFIED },
        { id: "base", status: "blocked", depends_on: ["root"] },
        { id: "after", status: "planned", depends_on: ["base"], verify: VERIFIED },
        { id: "other", status: "planned", verify: VERIFIED },
      ],
    })
    expect(summary.blocked).toEqual(["base"])
    expect(summary.blockedUnmet).toEqual({ base: ["root"] })
    expect(summary.unblock).toEqual(["root"])
    // Only the dependency that actually unblocks base; never the unrelated item.
    expect(Autopilot.batch(summary, 4)).toEqual(["root"])
    expect(Autopilot.roadmapComplete(summary)).toBe(false)
    const text = Autopilot.blockedInstruction(summary)
    expect(text).toContain("BLOCKED WORK")
    expect(text).toContain("NOT history")
    expect(text).toContain("base")
    expect(text).toContain("root")
  })

  it("falls back to ONE item when nothing is ready, so a cycle can never wedge or fan out", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned", depends_on: ["b"], verify: VERIFIED },
        { id: "b", status: "planned", depends_on: ["a"], verify: VERIFIED },
        { id: "c", status: "planned", depends_on: ["b"], verify: VERIFIED },
      ],
    })
    expect(summary.ready).toEqual([])
    expect(Autopilot.batch(summary, 4)).toEqual(["a"])
  })

  it("clamps the width and yields no batch for an unreadable roadmap", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "planned", verify: VERIFIED },
        { id: "b", status: "planned", verify: VERIFIED },
      ],
    })
    expect(Autopilot.batch(summary, 0)).toEqual(["a"])
    expect(Autopilot.batch(summary, -2)).toEqual(["a"])
    expect(Autopilot.batch(Autopilot.roadmapSummaryFrom(undefined), 4)).toEqual([])
  })

  it("describes a one-item batch sequentially and a real batch as a batch", () => {
    expect(Autopilot.stageInstruction([], 1)).toContain("Start the next planned item")
    expect(Autopilot.stageInstruction([], 1)).not.toContain("batch")
    expect(Autopilot.stageInstruction([], 2)).toContain("batch of up to 2")
    // In flight is the pool's active set, not the roadmap status column: the
    // continuation must never tell the conductor to start a batch beside it.
    const inFlight = Autopilot.stageInstruction(["a", "b"], 8)
    expect(inFlight).toContain("Items in flight (slot pool): a, b")
    expect(inFlight).toContain("resume barrier is still open")
    expect(inFlight).not.toContain("Start the next batch")
    const drained = Autopilot.stageInstruction(["a"], 8, false, false, [], [], ["b"])
    expect(drained).toContain("Newly claimed by the harness in this step: b")
  })
})

describe("Autopilot.currentStage", () => {
  it("prefers the in-progress item, else the first actionable one", () => {
    expect(
      Autopilot.currentStage({
        hasFeatures: true,
        inProgress: ["b"],
        inReview: [],
        merged: [],
        remaining: ["b", "c"],
        actionable: ["b", "c"],
        ready: ["b", "c"],
        blocked: [],
        blockedUnmet: {},
        unblock: [],
        done: 1,
        total: 3,
      }),
    ).toBe("b")
    expect(
      Autopilot.currentStage({
        hasFeatures: true,
        inProgress: [],
        inReview: [],
        merged: [],
        remaining: ["c"],
        actionable: ["c"],
        ready: ["c"],
        blocked: [],
        blockedUnmet: {},
        unblock: [],
        done: 2,
        total: 3,
      }),
    ).toBe("c")
  })

  it("returns undefined when there is no readable roadmap", () => {
    expect(Autopilot.currentStage(Autopilot.roadmapSummaryFrom(undefined))).toBeUndefined()
    expect(Autopilot.currentStage(Autopilot.roadmapSummaryFrom({ features: [] }))).toBeUndefined()
  })
})

describe("Autopilot.goalStage", () => {
  it("reports the step and progress for a roadmap goal", async () => {
    await using tmp = await tmpdir({
      init: async (dir) => {
        await Bun.write(
          path.join(dir, "docs", "roadmap.json"),
          JSON.stringify({
            features: [
              { id: "a", status: "done" },
              { id: "b", status: "in_progress" },
              { id: "c", status: "planned" },
            ],
          }),
        )
      },
    })
    const roadmapGoal: Goal = { ...goal, roadmap: true, maxTurns: UNBOUNDED_MAX_TURNS }
    expect(await Autopilot.goalStage(tmp.path, roadmapGoal)).toEqual({
      stage: "b",
      done: 1,
      total: 3,
      items: [
        { id: "b", status: "in_progress" },
        { id: "c", status: "pending" },
      ],
    })
  })

  it("omits the step for a custom goal or an unreadable roadmap", async () => {
    await using tmp = await tmpdir()
    expect(await Autopilot.goalStage(tmp.path, goal)).toBeUndefined()
    const roadmapGoal: Goal = { ...goal, roadmap: true }
    expect(await Autopilot.goalStage(tmp.path, roadmapGoal)).toBeUndefined()
  })
})

describe("backlog status normalization", () => {
  it("reads legacy status backlog as planned work (not parked)", () => {
    const summary = Autopilot.roadmapSummaryFrom({ features: [{ id: "a", status: "backlog" }] })
    expect(summary.actionable).toEqual(["a"])
    expect(summary.ready).toEqual(["a"])
    expect(Autopilot.roadmapComplete(summary)).toBe(false)
  })
})

describe("Autopilot continuation briefing", () => {
  const previous = { agent: "auto", model: { providerID: "test", modelID: "m" } as never, tools: undefined }

  it("carries the full scope+resume on the first turn", () => {
    const { part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal: { ...goal, roadmap: true },
      previous,
      roadmap: true,
      full: true,
    })
    expect(part.text).toContain("SCOPE:")
    expect(part.text).toContain("RESUME FIRST")
  })

  it("drops the full briefing on later turns so the conductor does not re-check state every turn", () => {
    const { part } = Autopilot.buildContinuation({
      sessionID: "ses_auto" as never,
      goal: { ...goal, roadmap: true },
      previous,
      roadmap: true,
      full: false,
    })
    expect(part.text).not.toContain("RESUME FIRST")
    expect(part.text).not.toContain("SCOPE:")
    expect(part.text).toContain("Stay in scope")
    // The harness-resolved work is the instruction; a rediscovery sweep is not.
    expect(part.text).toContain("IS the in-flight work the harness resolved")
  })
})

describe("Autopilot.preflightInstruction", () => {
  it("names the in-flight work and forbids merge/audit before it", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 4 feature(s)",
      inProgress: ["a"],
      inReview: ["b"],
      merged: ["c"],
      worktrees: [
        { id: "a", directory: "/tmp/wt/a", branch: "task/a", dirty: ["src/a.ts", "src/b.ts"], commits: 2 },
      ],
    })
    expect(text).toContain("<roadmap-preflight>")
    expect(text).toContain("in_progress in docs/roadmap.json: a")
    expect(text).toContain("a: 2 uncommitted file(s), 2 commit(s) on task/a")
    expect(text).toContain("with the reviewer (in_review): b")
    expect(text).toContain("merged, awaiting completion-audit: c")
    expect(text).toContain("RESUME FIRST: continue a, b")
    expect(text).toContain("REVIEW GATE: b is with the reviewer")
    expect(text).toContain("Do NOT run completion-audit or merge another item first")
    expect(text).toContain("</roadmap-preflight>")
  })

  it("prints the runner-queue state and one deterministic next step", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 3 feature(s)",
      inProgress: [],
      inReview: [],
      merged: ["c"],
      worktrees: [],
      queue: {
        pendingMerges: ["d"],
        claims: [{ item: "a", runnerId: "runner-1", worktree: "/tmp/wt/a" }],
        liveRunners: 2,
      },
    })
    expect(text).toContain("claimed by a live runner (do NOT start these again): a (runner-1 — /tmp/wt/a)")
    expect(text).toContain("merge queued, not landed yet: d")
    expect(text).toContain("live runner processes: 2")
    // Resuming reads the state; it does not ask the conductor to rediscover it.
    expect(text).toContain("NEXT STEP: run the completion audit")
    expect(text).toContain("promotes the merged items to done without sweeping the archive")
  })

  it("prints every place a previous process stopped, before any audit runs", () => {
    // The resume read model: in_progress, in_review, merged-not-done, queued
    // merges, live claims and open worktrees, plus one deterministic next step.
    // A resumed run reads this; it never rediscovers the state by scanning or
    // verifying the whole roadmap first.
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 6 feature(s)",
      inProgress: ["repair-c"],
      inReview: ["review-b"],
      merged: ["merged-a"],
      worktrees: [
        {
          id: "repair-c",
          branch: "task/repair-c",
          directory: "/tmp/wt/repair-c",
          dirty: ["src/a.ts"],
          commits: 2,
        } as never,
      ],
      queue: {
        pendingMerges: ["queued-d"],
        claims: [],
        liveRunners: 1,
      },
    })
    expect(text).toContain("Where the previous process stopped:")
    expect(text).toContain("- in_progress in docs/roadmap.json: repair-c")
    expect(text).toContain("- open task worktrees:")
    expect(text).toContain("repair-c: 1 uncommitted file(s), 2 commit(s) on task/repair-c")
    expect(text).toContain("- with the reviewer (in_review): review-b")
    expect(text).toContain("- merged, awaiting completion-audit: merged-a")
    expect(text).toContain("- merge queued, not landed yet: queued-d")
    expect(text).toContain("- live runner processes: 1")
    expect(text).toContain("RESUME FIRST: continue repair-c, review-b")
    expect(text).toContain("NEXT STEP: resume repair-c, review-b first")
    // The state block is self-contained: it opens and closes the preflight.
    expect(text.indexOf("Where the previous process stopped:")).toBeLessThan(text.indexOf("NEXT STEP:"))
  })

  it("names the open item as the next step while work is in flight", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 2 feature(s)",
      inProgress: ["a"],
      inReview: [],
      merged: ["c"],
      worktrees: [],
    })
    expect(text).toContain("NEXT STEP: resume a first")
  })

  it("treats an in_review item as in-flight and forbids starting a new batch", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 2 feature(s)",
      inProgress: [],
      inReview: ["review-x"],
      merged: [],
      worktrees: [],
    })
    expect(text).toContain("RESUME FIRST: continue review-x")
    expect(text).toContain("REVIEW GATE: review-x is with the reviewer")
    expect(text).toContain("NEXT STEP: resume review-x first")
    expect(text).not.toContain("Start the next ready batch")
    expect(text).not.toContain("Nothing is in progress")
  })

  it("names a spent review budget as the first blocker and starts nothing new", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 2 feature(s)",
      inProgress: [],
      inReview: ["review-x"],
      merged: ["merged-y"],
      worktrees: [],
      stuckReviews: [{ item: "review-x", agent: "reviewer", attempts: 3, max: 3 }],
    })
    expect(text).toContain("BLOCKED — subagent retry budget exhausted")
    expect(text).toContain("- review-x: reviewer interrupted 3/3 times")
    expect(text).toContain("NEXT STEP: unblock review-x first")
    expect(text).not.toContain("Start the next ready batch")
    expect(text).not.toContain("NEXT STEP: run the completion audit")
  })

  it("says the plan is clean when no worktree and no stage exist", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 2 feature(s)",
      inProgress: [],
      inReview: [],
      merged: [],
      worktrees: [],
    })
    expect(text).toContain("Nothing is in progress and no task worktree is open")
    expect(text).not.toContain("RESUME FIRST")
  })
})

describe("Autopilot.resumeHandoff", () => {
  it("states the exact batch and gate instead of the discovery checklist", () => {
    const text = Autopilot.resumeHandoff({
      condition: "Autopilot run complete: the roadmap",
      turn: 7,
      maxTurns: 9007199254740991,
      inProgress: [],
      batch: ["b-44", "b-45"],
      parallel: 2,
      isolation: 'ISOLATED TASK WORKTREES (mandatory):\n- b-44: directory="/tmp/wt/b-44"',
    })
    expect(text).toContain("turn=\"7/∞\"")
    expect(text).toContain("b-44, b-45")
    expect(text).toContain("/tmp/wt/b-44")
    expect(text).toContain("Gate (per item, independent of the batch)")
    // Nothing to rediscover: no resume checklist, no re-arming.
    expect(text).not.toContain("RESUME FIRST")
    expect(text).not.toContain("worktree(action=\"status\")")
  })

  it("names in-flight items first and reports a handover", () => {
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 3,
      maxTurns: 20,
      inProgress: ["a"],
      batch: ["a"],
      transferredFrom: "ses_old",
    })
    expect(text).toContain("resume exactly these first: a")
    expect(text).toContain("active in session ses_old")
    expect(text).toContain('"x"')
  })

  it("carries the preflight block when the harness resolved it", () => {
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 2,
      maxTurns: 20,
      inProgress: ["a"],
      batch: ["a"],
      preflight: "<roadmap-preflight>Roadmap health: ok</roadmap-preflight>",
    })
    expect(text).toContain("<roadmap-preflight>Roadmap health: ok</roadmap-preflight>")
  })

  it("says so when no item is ready instead of inventing work", () => {
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 1,
      maxTurns: 20,
      inProgress: [],
      batch: [],
    })
    expect(text).toContain("report the exact blocker")
  })

  it("names work in flight when the roadmap rows still read `planned`", () => {
    // PM4 2026-11-13: five live worktrees, zero `in_progress` rows. The
    // continuation said "nothing is in progress" and handed a full batch.
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 4,
      maxTurns: 20,
      inProgress: ["r46-00", "sec-03", "ui-03", "ui-04", "ui-07"],
      batch: [],
      parallel: 8,
    })
    expect(text).toContain("resume exactly these first: r46-00, sec-03, ui-03, ui-04, ui-07")
    expect(text).not.toContain("Nothing is in progress")
    expect(text).not.toContain("batch to start now")
    expect(text).toContain("RESUME BARRIER")
    expect(text).not.toContain("Newly claimed by the harness")
  })

  it("never reports an empty pipeline for a listed in-flight item", () => {
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 1,
      maxTurns: 20,
      inProgress: ["a"],
      batch: [],
      claimed: ["a"],
    })
    expect(text).toContain("resume exactly these first: a")
    expect(text).not.toContain("Nothing is in progress")
  })

  it("a delivery that only claims work names a batch, not a resume", () => {
    // The delivery path passes the pool's active set as inProgress and the
    // same list as claimed; nothing was carried over from a previous process.
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 1,
      maxTurns: 20,
      inProgress: ["a", "b"],
      batch: ["a", "b"],
      claimed: ["a", "b"],
      parallel: 2,
    })
    expect(text).toContain("Nothing is in progress. The batch to start now: a, b")
    expect(text).not.toContain("resume exactly these first")
    expect(text).not.toContain("Newly claimed by the harness")
  })

  it("states newly claimed items beside resumed work", () => {
    const text = Autopilot.resumeHandoff({
      condition: "x",
      turn: 4,
      maxTurns: 20,
      inProgress: ["a", "b"],
      batch: ["b"],
      claimed: ["b"],
      parallel: 2,
    })
    // Resumed work and work this step claimed are stated apart: the model must
    // not spend a turn "resuming" an item it has never started.
    expect(text).toContain("resume exactly these first: a.")
    expect(text).toContain("Newly claimed by the harness in this step: b")
    expect(text).not.toContain("resume exactly these first: a, b")
  })
})

describe("Autopilot stale halt latch", () => {
  it("is per session and clears without touching the persisted goal", () => {
    expect(Autopilot.isStaleHalted("ses_a")).toBe(false)
    Autopilot.markStaleHalt("ses_a")
    expect(Autopilot.isStaleHalted("ses_a")).toBe(true)
    expect(Autopilot.isStaleHalted("ses_b")).toBe(false)
    Autopilot.clearStaleHalt("ses_a")
    expect(Autopilot.isStaleHalted("ses_a")).toBe(false)
  })
})

describe("Autopilot.shouldContinue — handoff gate", () => {
  // The 2026-11-10 loop: a live routed chain already drives the turn; an
  // autopilot continuation would be a second driver re-sending the goal the
  // chain is executing.
  it("never injects while a handoff chain owns the turn", () => {
    expect(
      Autopilot.shouldContinue({
        auto: true,
        stopped: true,
        blocked: false,
        continues: 0,
        followupPending: false,
        handoffActive: true,
      }),
    ).toBe(false)
  })

  it("continues normally once the chain released the turn", () => {
    expect(
      Autopilot.shouldContinue({
        auto: true,
        stopped: true,
        blocked: false,
        continues: 0,
        followupPending: false,
        handoffActive: false,
      }),
    ).toBe(true)
  })
})

describe("Autopilot.continuationText — no re-execution", () => {
  it("carries the measured evidence and forbids repeating passed verification", () => {
    const text = Autopilot.continuationText({
      condition: "close both defects",
      turn: 3,
      maxTurns: 10,
      evidence: "Repository evidence at the end of the previous turn: HEAD abc123, 2 changed path(s).",
    })
    expect(text).toContain("HEAD abc123")
    expect(text).toContain("Do NOT re-run verification")
    expect(text).toContain("report completion")
  })

  it("still states the goal and the turn budget", () => {
    const text = Autopilot.continuationText({ condition: "all tests pass", turn: 1, maxTurns: 10 })
    expect(text).toContain('<autopilot-continue turn="1/10">')
    expect(text).toContain("all tests pass")
  })
})

// ADR-015: an open escalation is delivered as work, most severe first, with a
// reproduce-then-resolve-with-evidence instruction. A blocking P0 is named as
// the stop-gate owner.
describe("Autopilot.escalationInstruction", () => {
  const open = [
    { id: "e-p2", severity: "P2" as const, reason: "parked note" },
    { id: "e-p0", severity: "P0" as const, reason: "root guard pins every process", blocking: true },
    { id: "e-p1", severity: "P1" as const, reason: "audit finding", target: "reviewer" },
  ]

  it("renders nothing when nothing is open", () => {
    expect(Autopilot.escalationInstruction([])).toBe("")
  })

  it("orders P0, P1, P2 and names the evidence requirement", () => {
    const text = Autopilot.escalationInstruction(open)
    expect(text.indexOf("e-p0")).toBeLessThan(text.indexOf("e-p1"))
    expect(text.indexOf("e-p1")).toBeLessThan(text.indexOf("e-p2"))
    expect(text).toContain("REPRODUCE")
    expect(text).toContain("nutausik_escalation_resolve")
    expect(text).toContain("blocking")
    expect(text).toContain("-> reviewer")
  })

  it("does not invent work when the list is empty", () => {
    expect(Autopilot.escalationInstruction([])).not.toContain("OPEN ESCALATIONS")
  })

  // The store is per repository, but a diagnosis filed while working in
  // NoCowboy can name another checkout. Only that row carries a marker.
  it("marks an escalation filed by another repository and leaves its own unmarked", () => {
    const rows = [
      { id: "own", severity: "P1" as const, reason: "local audit finding", projectRoot: "/work/NoCowboy" },
      { id: "foreign", severity: "P1" as const, reason: "PM4 verifier deadlock", projectRoot: "/work/PuppetMaster4" },
      { id: "legacy", severity: "P2" as const, reason: "written before projects were recorded" },
    ]
    const text = Autopilot.escalationInstruction(rows, "/work/NoCowboy")
    const line = (id: string) => text.split("\n").find((item) => item.includes(` ${id} `)) ?? ""
    expect(line("own")).not.toContain("другой репозиторий")
    expect(line("legacy")).not.toContain("другой репозиторий")
    expect(line("foreign")).toContain("[другой репозиторий: /work/PuppetMaster4]")
  })

  it("compares project paths after normalisation, not by string identity", () => {
    const text = Autopilot.escalationInstruction(
      [{ id: "own", severity: "P1" as const, reason: "same checkout", projectRoot: "/work/NoCowboy/" }],
      "/work/NoCowboy",
    )
    expect(text).not.toContain("другой репозиторий")
  })
})

describe("Autopilot preflight/resume carry escalations", () => {
  const health = "roadmap: 3 items, 0 in progress"
  const escalations = [
    { id: "e-p0", severity: "P0" as const, reason: "root guard pins every process", blocking: true },
  ]

  it("preflight puts the escalation block before the roadmap state", () => {
    const text = Autopilot.preflightInstruction({
      health,
      inProgress: [],
      inReview: [],
      merged: [],
      worktrees: [],
      escalations,
    })
    expect(text).toContain("<open-escalations>")
    expect(text.indexOf("<open-escalations>")).toBeLessThan(text.indexOf(health))
  })

  it("resume handoff names the escalation before naming the batch", () => {
    const text = Autopilot.resumeHandoff({
      condition: "finish the roadmap",
      turn: 1,
      maxTurns: 10,
      inProgress: [],
      batch: ["next-item"],
      escalations,
    })
    expect(text).toContain("<open-escalations>")
    expect(text.indexOf("e-p0")).toBeLessThan(text.indexOf("next-item"))
  })

  it("both stay clean when no escalation is open", () => {
    const preflight = Autopilot.preflightInstruction({
      health,
      inProgress: [],
      inReview: [],
      merged: [],
      worktrees: [],
    })
    expect(preflight).not.toContain("<open-escalations>")
  })
})

describe("Autopilot human-blocked vs unverifiable (ADR-025)", () => {
  it("keeps an in-progress unverifiable item as machine work — the run does not stop", () => {
    const summary = Autopilot.roadmapSummaryFrom({ features: [{ id: "a", status: "in_progress" }] })
    // A startable feature with no proof is unverifiable, but it is already in
    // flight: an active worker is machine work, not a human blocker.
    expect(summary.unverifiable).toEqual(["a"])
    expect(Autopilot.humanBlockedStop(summary).stop).toBe(false)
  })

  it("stops human-blocked when the only remaining frontier is unverifiable planned work", () => {
    const summary = Autopilot.roadmapSummaryFrom({ features: [{ id: "a", status: "planned" }] })
    const verdict = Autopilot.humanBlockedStop(summary)
    expect(verdict.stop).toBe(true)
    expect(verdict.items).toEqual(["a"])
    expect(verdict.text).toContain("lack a runnable verify directive")
    expect(verdict.text).toContain("roadmap backfill-verify")
  })
})
