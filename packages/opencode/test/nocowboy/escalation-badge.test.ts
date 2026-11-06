import { describe, expect, test } from "bun:test"
import {
  escalationBadge,
  parseOpenEscalations,
  type EscalationView,
} from "../../../opencode/src/nocowboy/cli/cmd/tui/component/escalation-badge"

const item = (severity: EscalationView["severity"], id: string = severity): EscalationView => ({
  id,
  severity,
  reason: "blocked",
  target: "human",
})

describe("TUI escalation badge", () => {
  test("renders nothing when there are no open escalations", () => {
    expect(escalationBadge([])).toBeUndefined()
  })

  test("shows the count and the severity mix", () => {
    expect(escalationBadge([item("P0", "a"), item("P0", "b"), item("P1", "c")])).toEqual({
      text: "3 open · P0 2 · P1 1",
      severity: "P0",
    })
  })

  test("colors by the most severe open escalation", () => {
    expect(escalationBadge([item("P2")])?.severity).toBe("P2")
    expect(escalationBadge([item("P2"), item("P1")])?.severity).toBe("P1")
    expect(escalationBadge([item("P1"), item("P0"), item("P2")])?.severity).toBe("P0")
  })

  test("parses the NUTAUSIK listing and drops malformed rows", () => {
    const raw = JSON.stringify([
      { id: "e1", severity: "P0", reason: "missing creds", target: "human" },
      { id: "e2", severity: "P2", reason: "docs drift", target: "backlog" },
      { id: "bad", severity: "P9" },
      { severity: "P1" },
      null,
    ])
    expect(parseOpenEscalations(raw).map((row) => row.id)).toEqual(["e1", "e2"])
  })

  test("a non-array listing is treated as empty", () => {
    expect(parseOpenEscalations(JSON.stringify({ escalations: [] }))).toEqual([])
  })
})
