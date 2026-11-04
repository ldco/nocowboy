import { describe, expect, it } from "bun:test"
import type { KiloClient } from "@nocowboy/sdk/v2"
import type { useToast } from "@tui/ui/toast"
import { launchAutopilot } from "@/nocowboy/cli/cmd/tui/component/autopilot-row"

function harness(options: { onCommand?: () => void; result?: unknown } = {}) {
  const calls: any[] = []
  const toasts: { message: string; variant?: string }[] = []
  const client = {
    session: {
      command: async (input: any) => {
        calls.push(input)
        options.onCommand?.()
        return options.result ?? { data: {} }
      },
    },
  } as unknown as KiloClient
  const toast = {
    show: (input: { message: string; variant?: string }) => toasts.push(input),
  } as unknown as ReturnType<typeof useToast>
  return { sdk: { client }, toast, calls, toasts }
}

describe("launchAutopilot", () => {
  it("reports the session id and dispatches the command with the run arguments", async () => {
    const h = harness()
    const seen: string[] = []
    const id = await launchAutopilot({
      sdk: h.sdk,
      toast: h.toast,
      sessionID: "ses_1",
      command: "roadmap",
      onSession: (sessionID) => seen.push(sessionID),
      createSession: async () => undefined,
    })

    expect(id).toBe("ses_1")
    expect(seen).toEqual(["ses_1"])
    expect(h.calls).toEqual([{ sessionID: "ses_1", command: "roadmap", arguments: "" }])
    expect(h.toasts.map((t) => t.message)).toEqual(["Roadmap run started"])
  })

  it("does not dispatch when the user cancelled while the session was being created", async () => {
    const h = harness()
    let cancelled = false
    const id = await launchAutopilot({
      sdk: h.sdk,
      toast: h.toast,
      command: "roadmap",
      isCancelled: () => cancelled,
      createSession: async () => {
        cancelled = true
        return "ses_new"
      },
    })

    expect(id).toBe("ses_new")
    expect(h.calls).toEqual([])
    expect(h.toasts).toEqual([])
  })

  it("reports a failed commit part as an error, not a successful launch", async () => {
    const h = harness({
      result: {
        data: {
          info: { agent: "auto" },
          parts: [
            {
              type: "tool",
              tool: "commit",
              state: { status: "error", error: "git commit failed: hook rejected", metadata: { ok: false } },
            },
          ],
        },
      },
    })
    await launchAutopilot({
      sdk: h.sdk,
      toast: h.toast,
      sessionID: "ses_1",
      command: "commit-clean",
      createSession: async () => undefined,
    })

    expect(h.toasts).toEqual([{ message: "git commit failed: hook rejected", variant: "error" }])
  })

  it("does not claim success when the user cancelled during the command round trip", async () => {
    let cancelled = false
    const h = harness({ onCommand: () => (cancelled = true) })
    await launchAutopilot({
      sdk: h.sdk,
      toast: h.toast,
      sessionID: "ses_1",
      command: "commit-clean",
      isCancelled: () => cancelled,
      createSession: async () => undefined,
    })

    expect(h.calls).toHaveLength(1)
    expect(h.toasts).toEqual([])
  })
})
