import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { handoffChain } from "@/session/handoff-chain"
import type { HandoffToast } from "@/session/handoff-chain-state"
import { MAX_ROUTE_HOPS } from "@/session/handoff-chain-state"
import { MessageV2 } from "@/session/message-v2"
import { ModelID, ProviderID } from "@/provider/schema"

const PARENT = "msg_0000"
const sessionID = SessionID.descending()
const ref = { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model") }

/** An assistant message carrying a directive, shaped as the chain reads it. */
function assistant(id: string, agent: string, text: string): MessageV2.WithParts {
  const messageID = MessageID.make(id)
  const info: MessageV2.Assistant = {
    id: messageID,
    sessionID,
    role: "assistant",
    time: { created: Date.now() },
    parentID: MessageID.make(PARENT),
    modelID: ref.modelID,
    providerID: ref.providerID,
    mode: "build",
    agent,
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
  }
  return {
    info,
    parts: [{ id: PartID.ascending(), sessionID, messageID, type: "text", text, time: { start: 0, end: 0 }, synthetic: false }],
  }
}

describe("handoff chain — hop budget", () => {
  test("stops at MAX_ROUTE_HOPS routed turns and reports hop-limit", async () => {
    const history = [assistant("msg_0001", "auto", "#route: architect")]
    const ran: string[] = []
    const toasts: HandoffToast[] = []
    // The stage order the matrix allows, so the pair guard cannot fire before
    // the budget does: auto->architect->planner->worker->reviewer->auto...
    const order = ["architect", "planner", "worker", "reviewer", "auto", "architect", "planner", "worker"]
    let nextId = 2

    const result = await Effect.runPromise(
      handoffChain({
        sessionID: "ses_test",
        first: history[0],
        child: false,
        run: (agent) =>
          Effect.sync(() => {
            ran.push(agent)
            const following = order[ran.length] ?? "reviewer"
            const message = assistant(`msg_${String(nextId++).padStart(4, "0")}`, agent, `#route: ${following}`)
            history.push(message)
            return message
          }),
        resolve: (name) => Effect.succeed({ name, mode: "all" } as never),
        history: () => Effect.succeed(history),
        cancelled: () => false,
        toast: (toast) => Effect.sync(() => void toasts.push(toast)),
        fenced: () => Effect.void,
      }),
    )

    expect(MAX_ROUTE_HOPS).toBe(8)
    expect(ran).toEqual(order)
    expect(ran.length).toBe(MAX_ROUTE_HOPS)
    expect(toasts.some((toast) => toast.message.includes("reached the limit"))).toBe(true)
    // The chain returns the last routed turn, not the turn that started it.
    expect(String(result.info.id)).toBe(`msg_${String(nextId - 1).padStart(4, "0")}`)
  })

  test("a two-role ping-pong stops on the pair guard, before the budget", async () => {
    const history = [assistant("msg_0001", "auto", "#route: worker")]
    const ran: string[] = []
    const toasts: HandoffToast[] = []
    let nextId = 2

    await Effect.runPromise(
      handoffChain({
        sessionID: "ses_test",
        first: history[0],
        child: false,
        run: (agent) =>
          Effect.sync(() => {
            ran.push(agent)
            const following = agent === "worker" ? "reviewer" : "worker"
            const message = assistant(`msg_${String(nextId++).padStart(4, "0")}`, agent, `#route: ${following}`)
            history.push(message)
            return message
          }),
        resolve: (name) => Effect.succeed({ name, mode: "all" } as never),
        history: () => Effect.succeed(history),
        cancelled: () => false,
        toast: (toast) => Effect.sync(() => void toasts.push(toast)),
        fenced: () => Effect.void,
      }),
    )

    // auto->worker, then the worker/reviewer ping-pong: the fifth pair closes
    // the two-role tail and ends the chain well before the hop budget.
    expect(ran).toEqual(["worker", "reviewer", "worker", "reviewer", "worker"])
    expect(ran.length).toBeLessThan(MAX_ROUTE_HOPS)
    expect(toasts.some((toast) => toast.title === "Handoff loop")).toBe(true)
  })
})
