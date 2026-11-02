import { describe, expect, test } from "bun:test"
import type { Message, SessionStatus } from "@nocowboy/sdk/v2"
import { activeAgent } from "../../../src/cli/cmd/tui/component/prompt/active-agent"

const sessionID = "ses_test"

function user(id: string, agent: string): Message {
  return {
    id,
    sessionID,
    role: "user",
    agent,
    time: { created: 1 },
    model: { providerID: "test", modelID: "test" },
  }
}

function assistant(id: string, agent: string, completed?: number): Message {
  return {
    id,
    sessionID,
    role: "assistant",
    parentID: "msg_user",
    agent,
    mode: agent,
    time: { created: 1, completed },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: "test",
    providerID: "test",
    path: { cwd: "/tmp", root: "/tmp" },
  }
}

const busy: SessionStatus = { type: "busy" }
const idle: SessionStatus = { type: "idle" }

describe("activeAgent", () => {
  test("is undefined while the session is idle so the manual selection wins", () => {
    expect(activeAgent({ status: idle, messages: [user("msg_a", "auto"), assistant("msg_b", "worker", 2)] })).toBe(
      undefined,
    )
    expect(activeAgent({ status: undefined, messages: [assistant("msg_b", "worker")] })).toBe(undefined)
  })

  test("follows the agent recorded on the newest message of a running turn", () => {
    expect(activeAgent({ status: busy, messages: [user("msg_a", "auto")] })).toBe("auto")
    expect(activeAgent({ status: busy, messages: [user("msg_a", "auto"), assistant("msg_b", "worker")] })).toBe(
      "worker",
    )
  })

  test("follows a routed hop to another agent without touching the manual selection", () => {
    const messages = [user("msg_a", "auto"), assistant("msg_b", "auto"), assistant("msg_c", "worker")]
    expect(activeAgent({ status: busy, messages })).toBe("worker")
    messages.push(assistant("msg_d", "reviewer"))
    expect(activeAgent({ status: busy, messages })).toBe("reviewer")
  })

  test("returns to no active agent once the turn is over", () => {
    const messages = [user("msg_a", "auto"), assistant("msg_b", "worker", 3)]
    expect(activeAgent({ status: busy, messages })).toBe("worker")
    expect(activeAgent({ status: idle, messages })).toBe(undefined)
  })
})
