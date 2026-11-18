import {
  Bus,
  Effect,
  Fiber,
  Log,
  Session,
  SessionPrompt,
  SessionRunState,
  TuiEvent,
  capturedRequest,
  expect,
  it,
  mock,
  provideTmpdirServer,
  providerCfg,
  reply,
  spyOn,
  user,
  waitFor,
} from "./prompt-support"

it.live(
  "a user abort during the auto turn stops the handoff before it starts, visibly",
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
          title: "Aborted before the hop",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        // The auto turn writes the directive in its FIRST step and keeps going
        // through a tool call, so the abort lands while the turn is still open and
        // the directive sits in an earlier step of it.
        yield* llm.push(
          reply().text("#route: worker implement it\nImplement the follow-up.").tool("write", {
            filePath: "route-aborted.txt",
            content: "x",
          }),
        )
        // The second auto step never answers: the user aborts the turn there.
        yield* llm.hold("auto turn interrupted", new Promise(() => {}))

        const routed = yield* prompt
          .prompt({ sessionID: chat.id, agent: "auto", parts: [{ type: "text", text: "build it" }] })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* prompt.cancel(chat.id)
        yield* Fiber.join(routed)

        // No routed turn: the auto turn was aborted before the hop started.
        expect(yield* llm.calls).toBe(2)
        yield* waitFor(
          "aborted-before-hop toast",
          Effect.sync(() => toasts.find((message) => message.includes("was cancelled before it did the work"))),
        )
        const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
        expect(
          lines.some(
            (line) =>
              line.includes("handoff chain ended") &&
              line.includes('"stop":"cancelled"') &&
              line.includes('"target":"worker"'),
          ),
        ).toBe(true)
        expect(lines.filter((line) => line.includes("handoff accepted"))).toEqual([])
      }),
      { git: true, config: providerCfg },
    ),
  40_000,
)

// nocowboy_change: a hop that produced nothing while the user did NOT cancel is
// a preemption — something else interrupted the run before the target worked.
// Nothing was written, so the hop is put back instead of being lost, and the
// re-queue is logged and visible.
it.live(
  "a preempted hop is re-queued, logged and then runs",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const run = yield* SessionRunState.Service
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
          title: "Preempted hop",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.push(reply().text("#route: worker implement it\nImplement the follow-up.").stop())
        // First attempt hangs, then is interrupted WITHOUT a prompt.cancel — that
        // is a preemption, not a user abort.
        yield* llm.hold("first attempt", new Promise(() => {}))
        yield* llm.push(reply().text("worker did the work after the retry").stop())
        yield* llm.push(reply().text("reviewed — approved").stop())
        yield* llm.push(reply().text("closing").stop())

        const routed = yield* prompt
          .prompt({ sessionID: chat.id, agent: "auto", parts: [{ type: "text", text: "build it" }] })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* run.cancel(chat.id)
        const result = yield* Fiber.join(routed)

        expect(yield* llm.calls).toBe(5)
        const inputs = yield* llm.inputs
        expect(JSON.stringify(capturedRequest(inputs[2]).last)).toContain("<routed_task>")
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")

        yield* waitFor(
          "preempted hop toast",
          Effect.sync(() => toasts.find((message) => message.includes("was interrupted before it did any work"))),
        )
        const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
        expect(lines.some((line) => line.includes("handoff preempted, re-queuing"))).toBe(true)
        expect(lines.some((line) => line.includes("handoff ran"))).toBe(true)
        expect(lines.some((line) => line.includes("handoff chain ended") && line.includes('"stop":"cancelled"'))).toBe(
          false,
        )
      }),
      { git: true, config: providerCfg },
    ),
  40_000,
)
