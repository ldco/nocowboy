import { expect, spyOn, test } from "bun:test"
import { AgentMailbox, handoffAgent, nudgeAgent, type HandoffPort } from "@/nocowboy/agent-teams"

test("the default nudge path is the existing agent mailbox", async () => {
  const sent: Array<Record<string, unknown>> = []
  const spy = spyOn(AgentMailbox, "send").mockImplementation(async (input) => {
    sent.push(input as unknown as Record<string, unknown>)
    return {
      id: "m1",
      from: input.from,
      to: input.to,
      type: input.type ?? "text",
      content: input.content,
      timestamp: 1,
    }
  })

  try {
    await nudgeAgent({
      teamID: "team-1",
      from: "operator",
      to: "agent-1",
      content: "keep going: take the next roadmap step",
    })
  } finally {
    spy.mockRestore()
  }

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    teamID: "team-1",
    from: "operator",
    to: "agent-1",
    content: "keep going: take the next roadmap step",
  })
})

test("nudge delegates to the injected mailbox port", async () => {
  const sent: Array<Record<string, unknown>> = []
  await nudgeAgent(
    { teamID: "team-2", to: "agent-2", content: "continue" },
    {
      send: async (input) => {
        sent.push(input as unknown as Record<string, unknown>)
        return {
          id: "m1",
          from: input.from,
          to: input.to,
          type: input.type ?? "text",
          content: input.content,
          timestamp: 1,
        }
      },
    },
  )
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ teamID: "team-2", from: "operator", to: "agent-2", content: "continue" })
})

test("handoff persists through the existing NUTAUSIK handoff record", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> | undefined; ctx: unknown }> = []
  const save: HandoffPort = async (name, args, ctx) => {
    calls.push({ name, args, ctx })
    return { ok: true, text: "handoff saved" }
  }

  const result = await handoffAgent(
    {
      directory: "/tmp/project",
      sessionID: "ses_stalled",
      summary: "Hand off the stalled roadmap step",
      taskSlug: "progress-stall-detection",
      state: { state: "stalled", idle_ms: 900_000 },
    },
    { save },
  )

  expect(result).toEqual({ ok: true, text: "handoff saved" })
  expect(calls).toHaveLength(1)
  expect(calls[0]?.name).toBe("nutausik_handoff_save")
  expect(calls[0]?.args).toEqual({
    session_id: "ses_stalled",
    summary: "Hand off the stalled roadmap step",
    task_slug: "progress-stall-detection",
    state: { state: "stalled", idle_ms: 900_000 },
  })
  expect(calls[0]?.ctx).toEqual({ projectDir: "/tmp/project", sessionID: "ses_stalled" })
})

test("empty actions are rejected before touching the transport", async () => {
  await expect(
    nudgeAgent({ teamID: "team", to: "agent", content: "   " }, {
      send: async () => {
        throw new Error("must not be called")
      },
    }),
  ).rejects.toThrow("non-empty")
  await expect(
    handoffAgent(
      { directory: "/tmp/project", sessionID: "ses", summary: " " },
      {
        save: async () => {
          throw new Error("must not be called")
        },
      },
    ),
  ).rejects.toThrow("non-empty")
})
