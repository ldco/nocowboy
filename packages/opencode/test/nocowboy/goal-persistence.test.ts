import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { GoalService, UNBOUNDED_MAX_TURNS, isRestoredFromPreviousRun, restoredGoalNotice } from "../../src/nocowboy/session/goal"

// Goals are persisted so an autonomous run survives a restart (docs/adr/005).
// The module reads the directory per call, so pointing the env at a temp dir is
// enough to keep the test off the real data directory.
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nocowboy-goals-"))
  process.env.NOCOWBOY_GOALS_DIR = dir
})

afterEach(() => {
  delete process.env.NOCOWBOY_GOALS_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe("GoalService persistence", () => {
  test("a set goal is written to disk and read back", () => {
    GoalService.set("ses_abc", "all tests pass", 7)

    const goal = GoalService.get("ses_abc")
    expect(goal?.condition).toBe("all tests pass")
    expect(goal?.maxTurns).toBe(7)
    expect(goal?.react).toBe(0)

    // The state is on disk, not in a process-local map: a restart reads it.
    const files = readdirSync(dir)
    expect(files).toEqual(["ses_abc.json"])
    const onDisk = JSON.parse(readFileSync(join(dir, "ses_abc.json"), "utf-8"))
    expect(onDisk.condition).toBe("all tests pass")
    expect(onDisk.react).toBe(0)
  })

  test("autopilot mode is persisted and read back", () => {
    GoalService.set("ses_auto", "keep going", 5, true)
    expect(GoalService.get("ses_auto")?.auto).toBe(true)

    const onDisk = JSON.parse(readFileSync(join(dir, "ses_auto.json"), "utf-8"))
    expect(onDisk.auto).toBe(true)
  })

  test("setAuto flips the mode without touching target, budget or progress", () => {
    GoalService.set("ses_toggle", "fix auth", 9, false)
    GoalService.bumpReact("ses_toggle")
    GoalService.bumpReact("ses_toggle")

    const armed = GoalService.setAuto("ses_toggle", true)
    expect(armed?.auto).toBe(true)
    const goal = GoalService.get("ses_toggle")
    expect(goal?.auto).toBe(true)
    expect(goal?.condition).toBe("fix auth")
    expect(goal?.maxTurns).toBe(9)
    expect(goal?.react).toBe(2)

    GoalService.setAuto("ses_toggle", false)
    expect(GoalService.get("ses_toggle")?.auto).toBe(false)
    // No goal to flip is a no-op, not an error.
    expect(GoalService.setAuto("ses_absent", true)).toBeUndefined()
  })

  test("a roadmap run is persisted and read back", () => {
    GoalService.set("ses_roadmap", "run the roadmap", UNBOUNDED_MAX_TURNS, true, true)
    const goal = GoalService.get("ses_roadmap")
    expect(goal?.roadmap).toBe(true)
    expect(goal?.maxTurns).toBe(UNBOUNDED_MAX_TURNS)

    const onDisk = JSON.parse(readFileSync(join(dir, "ses_roadmap.json"), "utf-8"))
    expect(onDisk.roadmap).toBe(true)
  })

  test("a legacy goal file without the roadmap flag is not a roadmap run", () => {
    writeFileSync(
      join(dir, "ses_legacy_roadmap.json"),
      JSON.stringify({ condition: "old", react: 1, maxTurns: 4, createdAt: 1, auto: true }),
      "utf-8",
    )
    expect(GoalService.get("ses_legacy_roadmap")?.roadmap).toBe(false)
  })

  test("an unbounded goal is never exhausted, however many turns it reacts", () => {
    GoalService.set("ses_unbounded", "run the roadmap", UNBOUNDED_MAX_TURNS, true, true)
    expect(GoalService.exhausted("ses_unbounded")).toBe(false)
    for (let i = 0; i < 50; i++) GoalService.bumpReact("ses_unbounded")
    expect(GoalService.get("ses_unbounded")?.react).toBe(50)
    expect(GoalService.exhausted("ses_unbounded")).toBe(false)
  })

  test("a non-roadmap goal with a zero budget still stops immediately", () => {
    GoalService.set("ses_zero", "keep going", 0, true, false)
    expect(GoalService.exhausted("ses_zero")).toBe(true)
  })

  test("a goal set without auto is a manual goal", () => {
    GoalService.set("ses_manual", "keep going")
    expect(GoalService.get("ses_manual")?.auto).toBe(false)
  })

  test("a legacy goal file without auto reads back as manual", () => {
    writeFileSync(
      join(dir, "ses_legacy.json"),
      JSON.stringify({ condition: "old", react: 1, maxTurns: 4, createdAt: 1 }),
      "utf-8",
    )
    const goal = GoalService.get("ses_legacy")
    expect(goal?.condition).toBe("old")
    expect(goal?.auto).toBe(false)
  })

  test("lists all persisted goals", () => {
    GoalService.set("ses_one", "first", 4, true)
    GoalService.set("ses_two", "second", 2)

    const list = GoalService.list()
    expect(list.map((x) => x.sessionID).sort()).toEqual(["ses_one", "ses_two"])
    const one = list.find((x) => x.sessionID === "ses_one")
    expect(one?.goal.condition).toBe("first")
    expect(one?.goal.auto).toBe(true)
    expect(one?.goal.maxTurns).toBe(4)
    expect(list.find((x) => x.sessionID === "ses_two")?.goal.auto).toBe(false)
  })

  test("lists nothing when there are no goals", () => {
    expect(GoalService.list()).toEqual([])
  })

  test("the turn counter is persisted on every bump", () => {
    GoalService.set("ses_abc", "done", 3)
    expect(GoalService.bumpReact("ses_abc")).toBe(1)
    expect(GoalService.bumpReact("ses_abc")).toBe(2)

    const onDisk = JSON.parse(readFileSync(join(dir, "ses_abc.json"), "utf-8"))
    expect(onDisk.react).toBe(2)
    expect(GoalService.get("ses_abc")?.react).toBe(2)
  })

  test("the turn budget is exhausted at maxTurns", () => {
    GoalService.set("ses_abc", "done", 2)
    expect(GoalService.exhausted("ses_abc")).toBe(false)
    GoalService.bumpReact("ses_abc")
    expect(GoalService.exhausted("ses_abc")).toBe(false)
    GoalService.bumpReact("ses_abc")
    expect(GoalService.exhausted("ses_abc")).toBe(true)
  })

  test("clear removes the goal and its file", () => {
    GoalService.set("ses_abc", "done")
    GoalService.clear("ses_abc")
    expect(GoalService.get("ses_abc")).toBeUndefined()
    expect(readdirSync(dir)).toEqual([])
  })

  test("an unknown session has no goal, and bumping it is a no-op", () => {
    expect(GoalService.get("ses_missing")).toBeUndefined()
    expect(GoalService.bumpReact("ses_missing")).toBe(0)
    expect(GoalService.exhausted("ses_missing")).toBe(false)
  })

  test("a corrupt file is treated as no goal instead of throwing", () => {
    writeFileSync(join(dir, "ses_broken.json"), "{not json", "utf-8")
    expect(() => GoalService.get("ses_broken")).not.toThrow()
    expect(GoalService.get("ses_broken")).toBeUndefined()
  })

  test("session ids are sanitised into safe file names", () => {
    GoalService.set("ses/../weird id", "done")
    expect(GoalService.get("ses/../weird id")?.condition).toBe("done")
    expect(readdirSync(dir)).toEqual(["ses_.._weird_id.json"])
  })

  test("two sessions keep separate goals", () => {
    GoalService.set("ses_a", "goal a")
    GoalService.set("ses_b", "goal b")
    expect(GoalService.get("ses_a")?.condition).toBe("goal a")
    expect(GoalService.get("ses_b")?.condition).toBe("goal b")
    GoalService.clear("ses_a")
    expect(GoalService.get("ses_b")?.condition).toBe("goal b")
  })
})

describe("restored goal detection", () => {
  const goal = { condition: "all tests pass", react: 3, maxTurns: 20, createdAt: 1_000, auto: false }

  test("a goal created before the process started counts as restored", () => {
    expect(isRestoredFromPreviousRun(goal, 2_000)).toBe(true)
  })

  test("a goal created in this run is not restored", () => {
    expect(isRestoredFromPreviousRun(goal, 500)).toBe(false)
    expect(isRestoredFromPreviousRun(goal, 1_000)).toBe(false)
  })

  test("the notice names the condition and the turn budget", () => {
    const notice = restoredGoalNotice(goal)
    expect(notice).toContain("all tests pass")
    expect(notice).toContain("turn 3/20")
    expect(notice).toContain("/goal clear")
  })

  test("the notice shows an unbounded budget as ∞", () => {
    const notice = restoredGoalNotice({ ...goal, maxTurns: UNBOUNDED_MAX_TURNS, roadmap: true })
    expect(notice).toContain("turn 3/∞")
  })
})

describe("turn budget survives a restart", () => {
  test("react, maxTurns and createdAt are on disk, so a fresh process reads the same budget", () => {
    GoalService.set("ses_budget", "keep going", 7)
    expect(GoalService.bumpReact("ses_budget")).toBe(1)
    expect(GoalService.bumpReact("ses_budget")).toBe(2)

    // A restart is a fresh process reading the same file — the module reads the
    // directory per call, so the on-disk value is exactly what it will see.
    const onDisk = JSON.parse(readFileSync(join(dir, "ses_budget.json"), "utf-8"))
    expect(onDisk.react).toBe(2)
    expect(onDisk.maxTurns).toBe(7)
    expect(onDisk.createdAt).toBeGreaterThan(0)
    // Wall-clock liveness is measured from createdAt, which is also persisted.
    expect(GoalService.get("ses_budget")?.react).toBe(2)
  })

  test("the budget is not reset by re-reading the goal", () => {
    GoalService.set("ses_budget2", "keep going", 2)
    GoalService.bumpReact("ses_budget2")
    GoalService.bumpReact("ses_budget2")
    expect(GoalService.exhausted("ses_budget2")).toBe(true)
    // Reading again (what a new loop does) must not restart the counter.
    expect(GoalService.get("ses_budget2")?.react).toBe(2)
    expect(GoalService.exhausted("ses_budget2")).toBe(true)
  })
})

describe("audit state survives a roadmap re-arm", () => {
  test("a new session inherits the last verdict and the merge debt of the same project", () => {
    GoalService.set("ses_old", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    GoalService.setAudit("ses_old", {
      done: 3,
      head: "abc123",
      ok: false,
      mode: "completion",
      interrupted: true,
      interruptedReason: "timeout",
      interruptedStreak: 3,
    })
    GoalService.markMerged("ses_old")

    // A resume writes a fresh goal. Without the inherited verdict the guard
    // would see "never audited" and start the same sweep from zero.
    GoalService.set("ses_new", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    const goal = GoalService.get("ses_new")!
    expect(goal.audit?.head).toBe("abc123")
    expect(goal.audit?.interruptedStreak).toBe(3)
    expect(goal.audit?.interruptedReason).toBe("timeout")
    expect(goal.mergedSinceAudit).toBe(1)
    expect(goal.preflight).toBe(true)
  })

  test("a run in a different project inherits nothing", () => {
    GoalService.set("ses_old", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    GoalService.setAudit("ses_old", { done: 3, head: "abc123", ok: true, mode: "completion" })

    GoalService.set("ses_other", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/y")
    const goal = GoalService.get("ses_other")!
    expect(goal.audit).toBeUndefined()
    expect(goal.mergedSinceAudit).toBeUndefined()
  })

  test("a newer goal without a verdict does not hide the last audited one", () => {
    GoalService.set("ses_audited", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    GoalService.setAudit("ses_audited", {
      done: 3,
      head: "abc123",
      ok: false,
      mode: "completion",
      interrupted: true,
      interruptedReason: "timeout",
      interruptedStreak: 3,
    })
    GoalService.markMerged("ses_audited")

    // A resume armed but never audited is the NEWEST goal of the project. It
    // must not shadow the verdict of the run before it: that is how the ten
    // interrupted PM4 attempts became invisible to the next session.
    writeFileSync(
      join(dir, "ses_armed.json"),
      JSON.stringify({
        condition: "roadmap",
        react: 0,
        maxTurns: UNBOUNDED_MAX_TURNS,
        createdAt: Date.now() + 1000,
        auto: true,
        roadmap: true,
        preflight: true,
        project: "/proj/x",
      }),
      "utf-8",
    )

    GoalService.set("ses_next", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    const goal = GoalService.get("ses_next")!
    expect(goal.audit?.head).toBe("abc123")
    expect(goal.audit?.interruptedStreak).toBe(3)
    expect(goal.mergedSinceAudit).toBe(1)
  })

  test("the freshest verdict wins among audited goals", () => {
    const audited = (at: number, head: string) =>
      JSON.stringify({
        condition: "roadmap",
        react: 0,
        maxTurns: UNBOUNDED_MAX_TURNS,
        createdAt: at,
        auto: true,
        roadmap: true,
        project: "/proj/x",
        audit: { done: 1, head, ok: false, at, mode: "completion", interrupted: true, interruptedStreak: 1 },
      })
    writeFileSync(join(dir, "ses_old.json"), audited(1000, "oldhead"), "utf-8")
    writeFileSync(join(dir, "ses_fresher.json"), audited(2000, "newhead"), "utf-8")

    GoalService.set("ses_pick", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    expect(GoalService.get("ses_pick")?.audit?.head).toBe("newhead")
  })

  test("with no audited run in the project a fresh run starts clean", () => {
    writeFileSync(
      join(dir, "ses_armed_only.json"),
      JSON.stringify({
        condition: "roadmap",
        react: 0,
        maxTurns: UNBOUNDED_MAX_TURNS,
        createdAt: 5000,
        auto: true,
        roadmap: true,
        preflight: true,
        project: "/proj/x",
      }),
      "utf-8",
    )

    GoalService.set("ses_clean", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    const goal = GoalService.get("ses_clean")!
    expect(goal.audit).toBeUndefined()
    expect(goal.mergedSinceAudit).toBeUndefined()
  })

  test("a non-roadmap goal never inherits audit state", () => {
    GoalService.set("ses_old", "roadmap", UNBOUNDED_MAX_TURNS, true, true, undefined, undefined, undefined, "/proj/x")
    GoalService.setAudit("ses_old", { done: 3, head: "abc123", ok: true, mode: "completion" })

    GoalService.set("ses_plain", "all tests pass", 5, false, false, undefined, undefined, undefined, "/proj/x")
    expect(GoalService.get("ses_plain")?.audit).toBeUndefined()
  })
})
