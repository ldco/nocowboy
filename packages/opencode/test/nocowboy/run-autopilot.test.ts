import { describe, expect, it } from "bun:test"
import { resolveRunCommand } from "@/nocowboy/cli/cmd/run-autopilot"

function ok(input: Parameters<typeof resolveRunCommand>[0]) {
  const result = resolveRunCommand(input)
  if (!result.ok) throw new Error(`expected ok, got error: ${result.error}`)
  return result.value
}

describe("resolveRunCommand", () => {
  it("maps --agent goal to the autopilot command and drops the pseudo-agent", () => {
    expect(ok({ agent: "goal", message: "run the roadmap" })).toEqual({
      command: "autopilot",
      agent: undefined,
      arguments: "run the roadmap",
    })
  })

  it("maps --autopilot to the autopilot command and forwards --max-turns", () => {
    expect(ok({ autopilot: true, maxTurns: 7, message: "docs cleanup" })).toEqual({
      command: "autopilot",
      agent: undefined,
      arguments: "docs cleanup --max-turns 7",
    })
  })

  it("forwards --max-turns even with an empty scope", () => {
    expect(ok({ autopilot: true, maxTurns: 3, message: "" }).arguments).toBe("--max-turns 3")
  })

  it("maps --autopilot with no scope to the roadmap command", () => {
    expect(ok({ autopilot: true, message: "" })).toEqual({
      command: "roadmap",
      agent: undefined,
      arguments: "",
    })
    expect(ok({ autopilot: true, maxTurns: 3, message: "" })).toEqual({
      command: "roadmap",
      agent: undefined,
      arguments: "--max-turns 3",
    })
  })

  it("keeps a scoped --autopilot on the custom autopilot command", () => {
    expect(ok({ autopilot: true, message: "docs cleanup" }).command).toBe("autopilot")
  })

  it("does not append --max-turns for a non-autopilot command", () => {
    expect(ok({ command: "review", maxTurns: 5, message: "focus tests" })).toEqual({
      command: "review",
      agent: undefined,
      arguments: "focus tests",
    })
  })

  it("passes a normal prompt through untouched", () => {
    expect(ok({ agent: "worker", message: "hello" })).toEqual({
      command: undefined,
      agent: "worker",
      arguments: "hello",
    })
  })

  it("rejects --autopilot combined with another command", () => {
    const result = resolveRunCommand({ autopilot: true, command: "review", message: "x" })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("--autopilot")
  })

  it("resumes an interrupted autopilot run when resuming with no message", () => {
    expect(ok({ resume: true, message: "" })).toEqual({
      command: "autopilot",
      agent: undefined,
      arguments: "resume",
    })
  })

  it("does not treat a resume with a message as a resume", () => {
    expect(ok({ resume: true, message: "now do X" })).toEqual({
      command: undefined,
      agent: undefined,
      arguments: "now do X",
    })
  })

  it("lets an explicit command win over resume", () => {
    expect(ok({ resume: true, command: "review", message: "" }).command).toBe("review")
  })

  it("carries --scope minimal to a custom autopilot goal and its resume", () => {
    expect(ok({ autopilot: true, scope: "minimal", message: "fix styles" })).toEqual({
      command: "autopilot",
      agent: undefined,
      arguments: "fix styles --scope minimal",
    })
    expect(ok({ resume: true, scope: "minimal", message: "" }).arguments).toBe("resume --scope minimal")
    expect(ok({ autopilot: true, scope: "minimal", maxTurns: 3, message: "fix styles" }).arguments).toBe(
      "fix styles --max-turns 3 --scope minimal",
    )
  })

  it("does not carry --scope minimal to the whole roadmap or a plain prompt", () => {
    expect(ok({ autopilot: true, scope: "minimal", message: "" }).arguments).toBe("")
    expect(ok({ scope: "minimal", message: "fix styles" })).toEqual({
      command: undefined,
      agent: undefined,
      arguments: "fix styles",
    })
  })
})
