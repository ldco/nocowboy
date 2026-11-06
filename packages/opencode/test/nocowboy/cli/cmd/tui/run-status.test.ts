import { describe, expect, test } from "bun:test"
import { runStatusKey } from "@/nocowboy/cli/cmd/tui/component/prompt/run-status"

describe("runStatusKey", () => {
  test("idle shows no status", () => {
    expect(runStatusKey({ statusType: "idle", busyChildren: 0 })).toBeUndefined()
  })

  test("busy while writing shows writing", () => {
    expect(runStatusKey({ statusType: "busy", runningTool: "write", busyChildren: 0 })).toBe("status.writing")
  })

  test("busy while editing shows writing", () => {
    expect(runStatusKey({ statusType: "busy", runningTool: "edit", busyChildren: 0 })).toBe("status.writing")
  })

  test("busy without a tool shows thinking", () => {
    expect(runStatusKey({ statusType: "busy", busyChildren: 0 })).toBe("status.thinking")
  })

  test("retry shows working", () => {
    expect(runStatusKey({ statusType: "retry", busyChildren: 0 })).toBe("status.working")
  })

  test("one busy child shows a single agent working", () => {
    expect(runStatusKey({ statusType: "busy", busyChildren: 1 })).toBe("status.agentWorking")
  })

  test("two busy children show agents working", () => {
    expect(runStatusKey({ statusType: "busy", busyChildren: 2 })).toBe("status.agentsWorking")
  })

  test("one busy child takes priority over a write tool", () => {
    expect(runStatusKey({ statusType: "busy", runningTool: "write", busyChildren: 1 })).toBe(
      "status.agentWorking",
    )
  })

  test("several busy children take priority over a write tool", () => {
    expect(runStatusKey({ statusType: "busy", runningTool: "write", busyChildren: 3 })).toBe(
      "status.agentsWorking",
    )
  })
})
