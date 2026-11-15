/**
 * A refused import is never reported as done.
 *
 * workspace.import-backlog answers as agent "auto", and the toolbar used to
 * treat only "autopilot" as a local answer: a refusal reached the human as a
 * success toast (2026-11-15). The toast decision is one function so the rule is
 * testable outside the component.
 */
import { describe, expect, test } from "bun:test"
import { dispatchToast } from "@/nocowboy/cli/cmd/tui/component/autopilot-toast"

describe("dispatchToast", () => {
  test("a refusal shows the answer as an error", () => {
    const toast = dispatchToast({ answer: "refused", text: "Backlog ingestion rejected: no human approval", command: "workspace.import-backlog" })

    expect(toast.variant).toBe("error")
    expect(toast.message).toContain("no human approval")
  })

  test("a completed import shows the import summary as success", () => {
    const toast = dispatchToast({ answer: "done", text: "Backlog import: added 2 feature(s)", command: "workspace.import-backlog" })

    expect(toast.variant).toBe("success")
    expect(toast.message).toBe("Backlog import: added 2 feature(s)")
  })

  test("a completed import never falls back to a refusal string", () => {
    const toast = dispatchToast({ answer: "done", command: "workspace.import-backlog" })

    expect(toast.variant).toBe("success")
    expect(toast.message).not.toContain("rejected")
  })

  test("an ordinary run keeps the command success message", () => {
    const toast = dispatchToast({ answer: "none", success: "Run started", command: "roadmap" })

    expect(toast).toEqual({ message: "Run started", variant: "success" })
  })

  test("an ordinary run without a message names the command", () => {
    expect(dispatchToast({ answer: "none", command: "roadmap" }).variant).toBe("success")
    expect(dispatchToast({ answer: "none", command: "commit-clean" }).variant).toBe("success")
  })
})
