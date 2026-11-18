import {
  Bus,
  Effect,
  MessageV2,
  Session,
  SessionPrompt,
  TuiEvent,
  assistantDirectiveLines,
  capturedRequest,
  expect,
  it,
  provideTmpdirServer,
  providerCfg,
  reply,
  user,
  waitFor,
} from "./prompt-support"

it.live(
  "a routed turn that echoes its assignment does not self-route or spin another hop",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Route echo",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const directive = "#route: worker implement the probe\nWrite the fd probe test."
        yield* llm.push(reply().text(directive).stop(), reply().text(directive).stop())

        const toasts: string[] = []
        const bus = yield* Bus.Service
        yield* Effect.acquireRelease(
          bus.subscribeCallback(TuiEvent.ToastShow, (event) => {
            toasts.push(event.properties.message)
          }),
          (off) => Effect.sync(off),
        )
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "auto",
          parts: [{ type: "text", text: "wire the probe" }],
        })

        // Bounded: one model call per hop, and the echo never becomes a hop of
        // its own. This is the assertion that fails on the pre-fix tree (the
        // echo was consumed again and drove a self-route).
        const inputs = yield* llm.inputs
        expect(inputs).toHaveLength(2)

        // The routed assignment was delivered to the worker as the last message,
        // with the user role — not as a system block it could mirror back.
        const workerCall = capturedRequest(inputs[1])
        expect(workerCall.last?.role).toBe("user")
        expect(JSON.stringify(workerCall.last)).toContain("<routed_task>")
        expect(JSON.stringify(workerCall.last)).toContain("Write the fd probe test.")
        expect(workerCall.system).not.toContain("<routed_task>")
        expect(assistantDirectiveLines(inputs[1]?.messages)).toEqual([])

        // Two assistant messages, one per hop: auto then worker.
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.agent).toBe("worker")
        const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
        const assistants = msgs.filter((m) => m.info.role === "assistant")
        expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual(["auto", "worker"])
        // One session and one user message: the routed hop is a turn of THIS
        // session, never a child session of its own.
        expect(msgs.filter((m) => m.info.role === "user")).toHaveLength(1)
        expect(yield* sessions.children(chat.id)).toHaveLength(0)

        // The chain stopped without work, and the user is told why.
        yield* waitFor(
          "echo toast",
          Effect.sync(() => toasts.find((message) => message.includes("repeated the handoff"))),
        )
        // ...and the echo was never reported as a self-route: the copy is not a
        // new handoff, so "Already running as worker" must not appear at all.
        expect(toasts.filter((message) => message.includes("Already running as"))).toEqual([])
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// nocowboy_change: a directive is not necessarily in the LAST assistant step of
// a turn. When the step that carries it also calls a tool, the turn's final
// text is a later assistant message without a directive — the hop loop used to
// read only that last message and lose the handoff silently. The whole current
// turn must be scanned, and the hop-limit check must use the same selection.
it.live(
  "a directive in an earlier step of the turn still hands off",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Route earlier step",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.push(
          reply()
            .text("#route: worker implement it\nImplement the earlier step.")
            .tool("write", { filePath: "step-one.txt", content: "x" }),
          reply().text("step two, no directive").stop(),
          reply().text("worker did the work").stop(),
          reply().text("reviewed — approved").stop(),
          reply().text("closing").stop(),
        )

        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "auto",
          parts: [{ type: "text", text: "build it" }],
        })

        const inputs = yield* llm.inputs
        expect(inputs).toHaveLength(5)
        // The worker received the assignment written in the EARLIER step.
        const workerCall = capturedRequest(inputs[2])
        expect(workerCall.last?.role).toBe("user")
        expect(JSON.stringify(workerCall.last)).toContain("<routed_task>")
        expect(JSON.stringify(workerCall.last)).toContain("Implement the earlier step.")
        expect(workerCall.system).not.toContain("<routed_task>")
        expect(assistantDirectiveLines(inputs[2]?.messages)).toEqual([])

        // The worker's prose advances to the reviewer (stage default), and the
        // reviewer returns the turn to auto.
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")
        const assistants = (yield* MessageV2.filterCompactedEffect(chat.id)).filter((m) => m.info.role === "assistant")
        expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual([
          "auto",
          "auto",
          "worker",
          "reviewer",
          "auto",
        ])
        expect(yield* sessions.children(chat.id)).toHaveLength(0)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)
