import { beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  DEFAULT_ROADMAP_PARALLEL,
  GoalService,
  isRestoredFromPreviousRun,
  UNBOUNDED_MAX_TURNS,
} from "@/nocowboy/session/goal"
import { NoCowboySessionPrompt } from "@/nocowboy/session/prompt"

describe("NoCowboySessionPrompt.handleRoadmapCommand", () => {
  beforeEach(() => {
    GoalService.clear("roadmap-cmd-session")
    GoalService.clear("roadmap-other-session")
  })

  it("explains that the roadmap is complete when archiving emptied the active plan", () => {
    const result = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
      hasRoadmap: false,
      archived: { moved: 3 },
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") {
      expect(result.output).toContain("archived 3 finished feature(s)")
      expect(result.output).toContain("docs/roadmap_implemented.json")
      expect(result.output).toContain("No unfinished features left to run")
    }
  })

  it("starts an unbounded roadmap run with the roadmap target", () => {
    const result = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    expect(result.kind).toBe("run")
    // The template is rendered with the target, so the conductor is told it is
    // the roadmap even though /roadmap was invoked with no argument.
    if (result.kind === "run") expect(result.arguments).toContain("docs/roadmap.json")

    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.auto).toBe(true)
    expect(goal?.roadmap).toBe(true)
    expect(goal?.maxTurns).toBe(UNBOUNDED_MAX_TURNS)
    expect(goal?.condition).toContain("Autopilot run complete")
    expect(goal?.condition).toContain(NoCowboySessionPrompt.DEFAULT_ROADMAP_SCOPE)
    // The scope wall is part of the recorded goal, so a resumed or re-armed run
    // cannot reinterpret docs/backlog/** as remaining roadmap work.
    expect(goal?.condition).toContain("docs/backlog/**")
    expect(goal?.condition).toContain("never part of this run")
    // Isolation is the default, and a roadmap run is a parallel batch by
    // default: the palette/[FINISH ROADMAP] entry passes no flags, and a
    // sequential conductor there was the bug this default fixes.
    expect(goal?.isolate).toBe(true)
    expect(goal?.parallel).toBe(DEFAULT_ROADMAP_PARALLEL)
    expect(DEFAULT_ROADMAP_PARALLEL).toBeGreaterThan(1)
    // The first turn carries the batch width before any continuation exists.
    if (result.kind === "run") expect(result.arguments).toContain(`PARALLEL ${DEFAULT_ROADMAP_PARALLEL}`)
    // Unbounded: the turn budget never stops a roadmap run mid-roadmap.
    expect(GoalService.exhausted("roadmap-cmd-session")).toBe(false)
    GoalService.bumpReact("roadmap-cmd-session")
    expect(GoalService.exhausted("roadmap-cmd-session")).toBe(false)
  })

  it("opts out of isolation and forces the run sequential", () => {
    const result = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "--no-isolate",
    })
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.isolate).toBe(false)
    // Parallelism without worktrees means workers overwriting each other in
    // the human's tree — --no-isolate is always sequential. No width is stored,
    // so re-enabling isolation later restores the default batch.
    expect(goal?.parallel).toBeUndefined()
    if (result.kind === "run") {
      expect(result.arguments).toContain("ISOLATION OFF")
      expect(result.arguments).not.toContain("PARALLEL")
    }
    const status = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "status",
    })
    if (status.kind === "handled") expect(status.output).toContain("parallel: 1")
  })

  it("stores an explicit width but never advertises it without isolation", () => {
    const result = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "--no-isolate --parallel 3",
    })
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.isolate).toBe(false)
    // The requested width is kept for when isolation is re-enabled, but the
    // conductor is not told to batch while it has no worktrees.
    expect(goal?.parallel).toBe(3)
    expect(goal?.roadmap).toBe(true)
    if (result.kind === "run") {
      expect(result.arguments).toContain("ISOLATION OFF")
      expect(result.arguments).toContain("sequential")
      expect(result.arguments).not.toContain("PARALLEL 3")
    }
  })

  it("clamps --parallel 0/negative to sequential instead of the new default", () => {
    for (const flag of ["0", "-2"]) {
      GoalService.clear("roadmap-cmd-session")
      NoCowboySessionPrompt.handleRoadmapCommand({
        sessionID: "roadmap-cmd-session" as never,
        arguments: `--parallel ${flag}`,
      })
      const goal = GoalService.get("roadmap-cmd-session")
      expect(goal?.parallel).toBe(1)
      expect(goal?.roadmap).toBe(true)
    }
  })

  it("changes isolation/parallelism on a live run without resetting its turns", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-cmd-session")
    const updated = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "--no-isolate --parallel=2",
    })
    expect(updated.kind).toBe("handled")
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.react).toBe(1)
    expect(goal?.isolate).toBe(false)
    expect(goal?.parallel).toBe(2)
    expect(goal?.auto).toBe(true)
    // The mode line reports the EFFECTIVE width: without isolation the run is
    // sequential even though 2 is stored.
    if (updated.kind === "handled") expect(updated.output).toContain("parallel: 1")
  })

  it("honours an explicit turn budget", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "--max-turns 25",
    })
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.maxTurns).toBe(25)
    expect(goal?.roadmap).toBe(true)
  })

  it("never resets an already-active roadmap run", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-cmd-session")
    GoalService.bumpReact("roadmap-cmd-session")

    const again = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    expect(again.kind).toBe("handled")
    if (again.kind === "handled") expect(again.output).toContain("already active")

    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.react).toBe(2)
    expect(goal?.roadmap).toBe(true)
    expect(goal?.auto).toBe(true)
  })

  it("re-arms a paused roadmap run without resetting progress", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-cmd-session")
    GoalService.setAuto("roadmap-cmd-session", false)

    const resumed = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    // Resuming answers "continue": the caller delivers the exact state instead
    // of replaying the whole conductor template to a run that only paused.
    expect(resumed.kind).toBe("continue")

    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.react).toBe(1)
    expect(goal?.auto).toBe(true)
    expect(goal?.roadmap).toBe(true)
  })

  it("resumes through /roadmap resume without replaying the template", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-cmd-session")
    GoalService.setAuto("roadmap-cmd-session", false)
    const resumed = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "resume",
    })
    expect(resumed.kind).toBe("continue")
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.auto).toBe(true)
    expect(goal?.react).toBe(1)
  })

  it("hands a live run over from another session instead of starting a second one", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-other-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-other-session")

    const adopted = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
      liveRun: { sessionID: "roadmap-other-session", busy: false },
    })
    expect(adopted.kind).toBe("continue")
    if (adopted.kind === "continue") expect(adopted.transferredFrom).toBe("roadmap-other-session")

    // The goal moved — turn counter preserved, the source session released.
    expect(GoalService.get("roadmap-other-session")).toBeUndefined()
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.roadmap).toBe(true)
    expect(goal?.auto).toBe(true)
    expect(goal?.react).toBe(1)
    GoalService.clear("roadmap-other-session")
  })

  it("re-arms a run that was paused before it is handed over", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-other-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-other-session")
    // A crash sweep (or /autopilot off) pauses the run: the goal stays on disk
    // so it can be resumed, but its autopilot flag is off.
    GoalService.setAuto("roadmap-other-session", false)

    const adopted = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
      liveRun: { sessionID: "roadmap-other-session", busy: false },
    })

    expect(adopted.kind).toBe("continue")
    const goal = GoalService.get("roadmap-cmd-session")
    // Explicitly asking for the roadmap arms the adopted run again; otherwise
    // the handoff turn would run once and stop because auto is false.
    expect(goal?.auto).toBe(true)
    expect(goal?.react).toBe(1)
    GoalService.clear("roadmap-other-session")
    GoalService.clear("roadmap-cmd-session")
  })

  it("refuses to run two conductors while the other session is busy", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-other-session" as never,
      arguments: "",
    })
    const refused = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
      liveRun: { sessionID: "roadmap-other-session", busy: true },
    })
    expect(refused.kind).toBe("handled")
    if (refused.kind === "handled") expect(refused.output).toContain("already active in session")
    // No second goal was armed here.
    expect(GoalService.get("roadmap-cmd-session")).toBeUndefined()
    expect(GoalService.get("roadmap-other-session")?.roadmap).toBe(true)
    GoalService.clear("roadmap-other-session")
  })

  it("an explicit --max-turns deliberately restarts with a new budget", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    GoalService.bumpReact("roadmap-cmd-session")
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "--max-turns 5",
    })
    const goal = GoalService.get("roadmap-cmd-session")
    expect(goal?.maxTurns).toBe(5)
    expect(goal?.react).toBe(0)
  })

  it("refuses to arm an unbounded run in a project without a roadmap", () => {
    const refused = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
      hasRoadmap: false,
    })
    expect(refused.kind).toBe("handled")
    if (refused.kind === "handled") {
      expect(refused.output).toContain("No roadmap to run")
      expect(refused.output).toContain("docs/roadmap.json")
      expect(refused.output).toContain("/autopilot <scope>")
    }
    // No goal was armed: pressing "finish roadmap" in any project is safe.
    expect(GoalService.get("roadmap-cmd-session")).toBeUndefined()

    const resume = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "resume",
      hasRoadmap: false,
    })
    expect(resume.kind).toBe("handled")
    expect(GoalService.get("roadmap-cmd-session")).toBeUndefined()
  })

  it("still reports and clears a stale run when the roadmap disappeared", () => {
    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    const status = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "status",
      hasRoadmap: false,
    })
    expect(status.kind).toBe("handled")
    if (status.kind === "handled") expect(status.output).toContain("Roadmap run")

    const stop = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "stop",
      hasRoadmap: false,
    })
    expect(stop.kind).toBe("handled")
    expect(GoalService.get("roadmap-cmd-session")).toBeUndefined()
  })

  it("reports status and clears the run", () => {
    const none = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "status",
    })
    expect(none.kind).toBe("handled")
    if (none.kind === "handled") expect(none.output).toContain("No roadmap run")

    NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "",
    })
    const status = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "status",
    })
    expect(status.kind).toBe("handled")
    if (status.kind === "handled") expect(status.output).toContain("Roadmap run")

    const stop = NoCowboySessionPrompt.handleRoadmapCommand({
      sessionID: "roadmap-cmd-session" as never,
      arguments: "stop",
    })
    expect(stop.kind).toBe("handled")
    expect(GoalService.get("roadmap-cmd-session")).toBeUndefined()
  })
})

describe("NoCowboySessionPrompt.handleAutopilotCommand", () => {
  beforeEach(() => {
    GoalService.clear("autopilot-cmd-session")
  })

  it("arms the existing goal without resetting its target or budget", () => {
    GoalService.set("autopilot-cmd-session", "lint clean", 10)
    GoalService.bumpReact("autopilot-cmd-session")

    const result = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "",
    })
    expect(result.kind).toBe("run")
    if (result.kind === "run") expect(result.arguments).toBe("lint clean")

    const goal = GoalService.get("autopilot-cmd-session")
    expect(goal?.auto).toBe(true)
    // Target, budget and turn count survive re-arming.
    expect(goal?.condition).toBe("lint clean")
    expect(goal?.maxTurns).toBe(10)
    expect(goal?.react).toBe(1)
    expect(goal?.roadmap).toBe(false)
  })

  it("does not invent a roadmap target when there is no goal", () => {
    const result = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "",
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") expect(result.output).toContain("/roadmap")
    expect(GoalService.get("autopilot-cmd-session")).toBeUndefined()
  })

  it("pauses without clearing the goal", () => {
    GoalService.set("autopilot-cmd-session", "lint clean", 10, true)
    const result = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "off",
    })
    expect(result.kind).toBe("handled")
    const goal = GoalService.get("autopilot-cmd-session")
    expect(goal?.auto).toBe(false)
    expect(goal?.condition).toBe("lint clean")
    expect(goal?.maxTurns).toBe(10)
  })

  it("toggles: arms an idle goal and pauses an armed one", () => {
    GoalService.set("autopilot-cmd-session", "lint clean", 10, false)
    const armed = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "toggle",
    })
    expect(armed.kind).toBe("run")
    expect(GoalService.get("autopilot-cmd-session")?.auto).toBe(true)

    const paused = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "toggle",
    })
    expect(paused.kind).toBe("handled")
    expect(GoalService.get("autopilot-cmd-session")?.auto).toBe(false)
  })

  it("accepts a custom scope and a turn budget", () => {
    const result = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "fix the auth module --max-turns 7",
    })
    expect(result.kind).toBe("run")
    if (result.kind === "run") expect(result.arguments).toBe("fix the auth module")

    const goal = GoalService.get("autopilot-cmd-session")
    expect(goal?.auto).toBe(true)
    // A custom scope has no deterministic roadmap signal, so it stays a judged,
    // bounded run rather than an unbounded roadmap runner.
    expect(goal?.roadmap).toBe(false)
    expect(goal?.condition).toContain("fix the auth module")
    expect(goal?.condition).not.toContain("--max-turns")
    expect(goal?.maxTurns).toBe(7)
  })

  it("resumes an active run without resetting its budget", () => {
    GoalService.set("autopilot-cmd-session", "Autopilot run complete: x.", 20, true)
    GoalService.bumpReact("autopilot-cmd-session")
    GoalService.bumpReact("autopilot-cmd-session")

    const none = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "no-goal-session" as never,
      arguments: "resume",
    })
    expect(none.kind).toBe("handled")
    if (none.kind === "handled") expect(none.output).toContain("No active autopilot run")

    const resumed = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "resume",
    })
    expect(resumed.kind).toBe("run")
    const goal = GoalService.get("autopilot-cmd-session")
    expect(goal?.react).toBe(2)
    expect(goal?.maxTurns).toBe(20)
    expect(goal?.auto).toBe(true)
  })

  it("reports status and clears the run", () => {
    const none = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "status",
    })
    expect(none.kind).toBe("handled")
    if (none.kind === "handled") expect(none.output).toContain("No autopilot run")

    NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "docs cleanup",
    })
    const status = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "status",
    })
    expect(status.kind).toBe("handled")
    if (status.kind === "handled") {
      expect(status.output).toContain("docs cleanup")
      expect(status.output).toContain("autopilot")
    }

    const stop = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "stop",
    })
    expect(stop.kind).toBe("handled")
    expect(GoalService.get("autopilot-cmd-session")).toBeUndefined()
  })

  it("re-stamps a goal restored from a previous process when it is resumed", () => {
    // A goal restored from a previous server process predates PROCESS_STARTED_AT.
    // If resume does not re-stamp it, the live-run rule keeps treating the
    // running conductor as a ghost and a second /roadmap arms a parallel run
    // over it. Own goals dir: this test writes a hand-aged goal file.
    const goals = mkdtempSync(path.join(tmpdir(), "nocowboy-resume-stale-"))
    const session = "resume-stale-session"
    process.env.NOCOWBOY_GOALS_DIR = goals
    try {
      GoalService.set(session, "finish the roadmap", 10, true, true)
      const file = path.join(goals, `${session}.json`)
      const parsed = JSON.parse(readFileSync(file, "utf-8"))
      parsed.createdAt = Date.now() - 60_000
      writeFileSync(file, JSON.stringify(parsed))
      const stale = GoalService.get(session)!
      expect(isRestoredFromPreviousRun(stale, Date.now())).toBe(true)

      const result = NoCowboySessionPrompt.handleAutopilotCommand({
        sessionID: session as never,
        arguments: "resume",
      })

      expect(result.kind).toBe("run")
      const goal = GoalService.get(session)!
      // Live in this process now — the stale rule no longer hides it.
      expect(isRestoredFromPreviousRun(goal, Date.now() - 5_000)).toBe(false)
      // Resume keeps budget and progress: only liveness/ownership re-stamped.
      expect(goal.react).toBe(stale.react)
      expect(goal.maxTurns).toBe(10)
      expect(goal.auto).toBe(true)
      expect(goal.condition).toBe("finish the roadmap")
      GoalService.clear(session)
    } finally {
      delete process.env.NOCOWBOY_GOALS_DIR
      rmSync(goals, { recursive: true, force: true })
    }
  })
})

describe("NoCowboySessionPrompt.handleGoalCommand", () => {
  beforeEach(() => {
    GoalService.clear("goal-cmd-session")
  })

  it("returns 'run' for a real goal condition", () => {
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "all tests pass",
    })
    expect(result.kind).toBe("run")
  })

  it("sets a deterministic manual goal for a plain condition", () => {
    NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "all tests pass",
    })
    const goal = GoalService.get("goal-cmd-session")
    expect(goal?.condition).toBe("all tests pass")
    expect(goal?.auto).toBe(false)
  })

  it("sets an autopilot goal for --auto and shows it in status", () => {
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "--auto keep going --max-turns 5",
    })
    expect(result.kind).toBe("run")

    const goal = GoalService.get("goal-cmd-session")
    expect(goal?.condition).toBe("keep going")
    expect(goal?.auto).toBe(true)
    expect(goal?.maxTurns).toBe(5)

    const status = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "status",
    })
    expect(status.kind).toBe("handled")
    if (status.kind === "handled") expect(status.output).toContain("autopilot")
  })

  it("does not treat a condition that starts with a sub-command word as a command", () => {
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "clear the cache",
    })
    expect(result.kind).toBe("run")
    expect(GoalService.get("goal-cmd-session")?.condition).toBe("clear the cache")

    const stop = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "stop the flaky test",
    })
    expect(stop.kind).toBe("run")
    expect(GoalService.get("goal-cmd-session")?.condition).toBe("stop the flaky test")
  })

  it("rejects a flags-only goal with usage", () => {
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "--auto",
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") expect(result.output).toContain("Usage")
    expect(GoalService.get("goal-cmd-session")).toBeUndefined()
  })

  it("reports no active goal for status", () => {
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "status",
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") {
      expect(result.output).toContain("No active goal")
    }
  })

  it("reports active goal status with turn progress", () => {
    GoalService.set("goal-cmd-session", "lint clean", 10)
    GoalService.bumpReact("goal-cmd-session")
    GoalService.bumpReact("goal-cmd-session")
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "status",
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") {
      expect(result.output).toContain("lint clean")
      expect(result.output).toContain("2/10")
    }
  })

  it("reports exhausted budget in status", () => {
    GoalService.set("goal-cmd-session", "lint clean", 2)
    GoalService.bumpReact("goal-cmd-session")
    GoalService.bumpReact("goal-cmd-session")
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "status",
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") {
      expect(result.output).toContain("exhausted")
    }
  })

  it("clears the goal for 'clear'", () => {
    GoalService.set("goal-cmd-session", "lint clean")
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "clear",
    })
    expect(result.kind).toBe("handled")
    if (result.kind === "handled") {
      expect(result.output).toContain("Goal cleared")
    }
    expect(GoalService.get("goal-cmd-session")).toBeUndefined()
  })

  it("clears the goal for 'cancel' and 'stop' aliases", () => {
    GoalService.set("goal-cmd-session", "lint clean")
    const result = NoCowboySessionPrompt.handleGoalCommand({
      sessionID: "goal-cmd-session" as never,
      arguments: "stop",
    })
    expect(result.kind).toBe("handled")
    expect(GoalService.get("goal-cmd-session")).toBeUndefined()
  })
})
