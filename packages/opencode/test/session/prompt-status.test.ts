import {
  Effect,
  Exit,
  Fiber,
  Session,
  SessionPrompt,
  SessionStatus,
  defer,
  expect,
  it,
  provideTmpdirServer,
  providerCfg,
  reply,
  seed,
  unix,
  user,
  waitFor,
} from "./prompt-support"

it.live(
  "loop sets status to busy then idle",
  () =>
    provideTmpdirServer(
      // kilocode_change start - hold the model response instead of cancelling an infinite stream
      Effect.fnUntraced(function* ({ llm }) {
        const gate = defer<void>()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service

        yield* llm.push(reply().wait(gate.promise).text("done").stop())

        const chat = yield* sessions.create({ title: "Pinned" })
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* waitFor(
          "busy status",
          status.get(chat.id).pipe(Effect.map((item) => (item.type === "busy" ? item : undefined))),
        )
        gate.resolve()
        yield* Fiber.await(fiber)
        yield* waitFor(
          "idle status",
          status.get(chat.id).pipe(Effect.map((item) => (item.type === "idle" ? item : undefined))),
        )
      }),
      // kilocode_change end
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change
)

// Cancel semantics

it.live(
  "cancel interrupts loop and resolves with an assistant message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* seed(chat.id)

        yield* llm.hang

        yield* user(chat.id, "more")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* prompt.cancel(chat.id)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
        }
      }),
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change - Windows CI can take longer to cancel the live loop
)

unix(
  // kilocode_change
  "cancel records MessageAbortedError on interrupted process",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        yield* user(chat.id, "hello")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* prompt.cancel(chat.id)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          const info = exit.value.info
          if (info.role === "assistant") {
            expect(info.error?.name).toBe("MessageAbortedError")
          }
        }
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)
