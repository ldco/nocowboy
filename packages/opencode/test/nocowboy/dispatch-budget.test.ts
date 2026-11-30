import { describe, expect, it } from "bun:test"
import {
  consumeFreshSubagent,
  freshSubagentGate,
  FRESH_SUBAGENT_STOP_TEXT,
  MAX_FRESH_SUBAGENTS,
  resetFreshSubagentBudget,
} from "@/nocowboy/autopilot/dispatch-budget"

describe("NC-1 fresh-subagent budget", () => {
  it("allows up to MAX_FRESH_SUBAGENTS fresh dispatches from one goal session", () => {
    const parent = "goal-session-1"
    resetFreshSubagentBudget(parent)
    for (let i = 1; i <= MAX_FRESH_SUBAGENTS; i++) {
      const verdict = consumeFreshSubagent(parent)
      expect(verdict.allowed).toBe(true)
      expect(verdict.used).toBe(i)
    }
    // The next dispatch is refused, with the used count still at the cap.
    const refused = consumeFreshSubagent(parent)
    expect(refused.allowed).toBe(false)
    if (!refused.allowed) {
      expect(refused.used).toBe(MAX_FRESH_SUBAGENTS)
      expect(refused.max).toBe(MAX_FRESH_SUBAGENTS)
    }
    resetFreshSubagentBudget(parent)
  })

  it("keeps separate budgets per parent session", () => {
    const a = "goal-session-a"
    const b = "goal-session-b"
    resetFreshSubagentBudget(a)
    resetFreshSubagentBudget(b)
    consumeFreshSubagent(a)
    // b is untouched by a's dispatch.
    const verdictB = consumeFreshSubagent(b)
    expect(verdictB.allowed).toBe(true)
    expect((verdictB as { used: number }).used).toBe(1)
    resetFreshSubagentBudget(a)
    resetFreshSubagentBudget(b)
  })

  it("reset frees the budget for a session", () => {
    const parent = "goal-session-reset"
    resetFreshSubagentBudget(parent)
    for (let i = 1; i <= MAX_FRESH_SUBAGENTS; i++) consumeFreshSubagent(parent)
    expect(consumeFreshSubagent(parent).allowed).toBe(false)
    const previous = resetFreshSubagentBudget(parent)
    expect(previous).toBe(MAX_FRESH_SUBAGENTS)
    expect(consumeFreshSubagent(parent).allowed).toBe(true)
    resetFreshSubagentBudget(parent)
  })

  it("stop text is terminal and actionable", () => {
    const text = FRESH_SUBAGENT_STOP_TEXT(MAX_FRESH_SUBAGENTS)
    expect(text).toContain("budget exhausted")
    expect(text).toContain("Do not call task again")
    expect(text).toContain("final answer")
  })

  it("gate returns undefined while budget remains and a refusal when spent", () => {
    const parent = "goal-session-gate"
    resetFreshSubagentBudget(parent)
    const title = "review the diff"
    for (let i = 1; i <= MAX_FRESH_SUBAGENTS; i++) {
      const verdict = freshSubagentGate({ title, parentSessionId: parent })
      expect(verdict).toBeUndefined()
    }
    const refusal = freshSubagentGate({ title, parentSessionId: parent })
    expect(refusal).toBeDefined()
    expect(refusal?.title).toBe(title)
    expect(refusal?.output).toContain("budget exhausted")
    expect(refusal?.metadata).toEqual({ parentSessionId: parent, freshDispatches: MAX_FRESH_SUBAGENTS })
    resetFreshSubagentBudget(parent)
  })
})
