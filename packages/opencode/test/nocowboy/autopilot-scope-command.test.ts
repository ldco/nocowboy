import { beforeEach, describe, expect, it } from "bun:test"
import { GoalService } from "@/nocowboy/session/goal"
import { NoCowboySessionPrompt } from "@/nocowboy/session/prompt"

describe("NoCowboySessionPrompt.handleAutopilotCommand --scope minimal", () => {
  beforeEach(() => {
    GoalService.clear("autopilot-cmd-session")
  })

  it("strips --scope minimal from the custom scope and flags the run as minimal", () => {
    const result = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "fix styles of one element --scope minimal --max-turns 4",
    })
    expect(result).toEqual({ kind: "run", arguments: "fix styles of one element", minimal: true })
    const goal = GoalService.get("autopilot-cmd-session")
    expect(goal?.condition).toBe("Autopilot run complete: fix styles of one element.")
    expect(goal?.condition).not.toContain("--scope")
    expect(goal?.maxTurns).toBe(4)
  })

  it("does not flag a normal autopilot run as minimal", () => {
    const result = NoCowboySessionPrompt.handleAutopilotCommand({
      sessionID: "autopilot-cmd-session" as never,
      arguments: "fix styles of one element",
    })
    expect(result).toEqual({ kind: "run", arguments: "fix styles of one element" })
  })
})
