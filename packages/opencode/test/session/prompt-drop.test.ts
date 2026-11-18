import {
  Bus,
  Effect,
  Fiber,
  Log,
  Session,
  SessionPrompt,
  TuiEvent,
  expect,
  it,
  mock,
  provideTmpdirServer,
  providerCfg,
  reply,
  spyOn,
  subagentCfg,
  user,
  waitFor,
} from "./prompt-support"

it.live(
  "a self-route and a subagent route are visible drops with a logged verdict",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const bus = yield* Bus.Service
        const toasts: string[] = []
        yield* Effect.acquireRelease(
          bus.subscribeCallback(TuiEvent.ToastShow, (event) => {
            toasts.push(event.properties.message)
          }),
          (off) => Effect.sync(off),
        )
        const decisions = spyOn(Log.create({ service: "handoff" }), "info")
        const permission = [{ permission: "*", pattern: "*", action: "allow" as const }]

        const self = yield* sessions.create({ title: "Self route", permission })
        yield* llm.push(reply().text("#route: auto keep going\nTry again.").stop())
        const selfResult = yield* prompt.prompt({
          sessionID: self.id,
          agent: "auto",
          parts: [{ type: "text", text: "do it" }],
        })
        // No hop: the turn ends with the auto message that wrote the directive.
        expect(yield* llm.calls).toBe(1)
        expect(selfResult.info.role).toBe("assistant")
        if (selfResult.info.role === "assistant") expect(selfResult.info.agent).toBe("auto")

        const sub = yield* sessions.create({ title: "Subagent route", permission })
        yield* llm.push(reply().text("#route: helper do it\nDo the work.").stop())
        const subResult = yield* prompt.prompt({
          sessionID: sub.id,
          agent: "auto",
          parts: [{ type: "text", text: "do it" }],
        })
        expect(yield* llm.calls).toBe(2)
        expect(subResult.info.role).toBe("assistant")
        if (subResult.info.role === "assistant") expect(subResult.info.agent).toBe("auto")

        yield* waitFor(
          "self drop toast",
          Effect.sync(() => toasts.find((message) => message.includes('Already running as "auto"'))),
        )
        expect(toasts.some((message) => message.includes('"helper" is a subagent'))).toBe(true)

        const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
        expect(lines.some((line) => line.includes("handoff dropped") && line.includes("drop:self"))).toBe(true)
        expect(lines.some((line) => line.includes("handoff dropped") && line.includes("drop:subagent"))).toBe(true)
        expect(lines.filter((line) => line.includes("handoff accepted"))).toEqual([])
      }),
      { git: true, config: subagentCfg },
    ),
  40_000,
)

// nocowboy_change: a user abort of a running hop is an explicit, visible event.
// The hop is not re-queued behind the user's back (they cancelled it), and the
// log says which stop reason ended the chain.
it.live(
  "a hop cancelled by the user is logged as cancelled and not re-run",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const bus = yield* Bus.Service
        const toasts: string[] = []
        yield* Effect.acquireRelease(
          bus.subscribeCallback(TuiEvent.ToastShow, (event) => {
            toasts.push(event.properties.message)
          }),
          (off) => Effect.sync(off),
        )
        const decisions = spyOn(Log.create({ service: "handoff" }), "info")
        const chat = yield* sessions.create({
          title: "Cancelled hop",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.push(reply().text("#route: worker implement it\nImplement the follow-up.").stop())
        // The hop never answers: it stays in flight until the user aborts.
        yield* llm.hold("worker was interrupted", new Promise(() => {}))

        const routed = yield* prompt
          .prompt({ sessionID: chat.id, agent: "auto", parts: [{ type: "text", text: "build it" }] })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* prompt.cancel(chat.id)
        yield* Fiber.join(routed)

        // No retry: a user abort must not put the hop back.
        expect(yield* llm.calls).toBe(2)
        yield* waitFor(
          "cancelled hop toast",
          Effect.sync(() => toasts.find((message) => message.includes("was cancelled before it did the work"))),
        )
        const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
        expect(lines.some((line) => line.includes("handoff chain ended") && line.includes('"stop":"cancelled"'))).toBe(
          true,
        )
        expect(lines.filter((line) => line.includes("preempted"))).toEqual([])
      }),
      { git: true, config: providerCfg },
    ),
  40_000,
)
