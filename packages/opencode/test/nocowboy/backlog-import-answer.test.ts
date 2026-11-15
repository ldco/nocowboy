import { describe, expect, it } from "bun:test"
import { classifyLocalAnswer } from "@/nocowboy/roadmap/backlog-import-answer"
import { BACKLOG_IMPORT_REJECTION } from "@/nocowboy/roadmap/backlog-import-guard"

describe("classifyLocalAnswer", () => {
  it("reports a refused import as an error, not as done", () => {
    const answer = classifyLocalAnswer({
      command: "workspace.import-backlog",
      agent: "auto",
      text: BACKLOG_IMPORT_REJECTION + ": no human approval for this import.",
    })
    expect(answer).toBe("refused")
  })

  it("reports a failed import as an error", () => {
    const answer = classifyLocalAnswer({
      command: "workspace.import-backlog",
      agent: "auto",
      text: "Backlog import failed: docs/roadmap.json is not valid JSON",
    })
    expect(answer).toBe("refused")
  })

  it("reports a completed import as done", () => {
    const answer = classifyLocalAnswer({
      command: "workspace.import-backlog",
      agent: "auto",
      text: "Backlog import: added 2 feature(s) to docs/roadmap.json and moved 2 file(s) to docs/backlog/working/.",
    })
    expect(answer).toBe("done")
  })

  it("ignores an answer from another agent", () => {
    const answer = classifyLocalAnswer({
      command: "workspace.import-backlog",
      agent: "build",
      text: "Backlog import: added 1 feature(s)",
    })
    expect(answer).toBe("none")
  })

  it("keeps the roadmap behaviour: a local autopilot answer is an error", () => {
    expect(classifyLocalAnswer({ command: "roadmap", agent: "autopilot", text: "No roadmap" })).toBe("refused")
    expect(classifyLocalAnswer({ command: "roadmap", agent: "auto", text: "started" })).toBe("none")
  })
})
