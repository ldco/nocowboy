import {
  Effect,
  Exit,
  Fiber,
  Session,
  SessionProcessor,
  SessionPrompt,
  expect,
  it,
  provideTmpdirServer,
  providerCfg,
  reply,
  user,
} from "./prompt-support"

it.live("does not loop empty assistant turns for a simple reply", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Prompt regression" })

      yield* llm.text("packages/opencode/src/session/processor.ts")
      // A direct user → worker turn is not a pipeline chain: it ends with the
      // worker's answer (no stage default at hop 0).
      yield* llm.text("Reported.")

      const result = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        parts: [{ type: "text", text: "Where is SessionProcessor?" }],
      })

      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("worker")

      const msgs = yield* sessions.messages({ sessionID: session.id })
      const assistants = msgs.filter((msg) => msg.info.role === "assistant")
      // One worker answer: no empty-turn loop and no hub turn at hop 0.
      expect(assistants).toHaveLength(1)
      expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual(["worker"])
      expect(
        assistants.some((m) => m.parts.some((part) => part.type === "text" && part.text.includes("processor.ts"))),
      ).toBe(true)
      expect(yield* llm.calls).toBe(1)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live(
  "records aborted errors when prompt is cancelled mid-stream",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({ title: "Prompt cancel regression" })

        yield* llm.hang

        const fiber = yield* prompt
          .prompt({
            sessionID: session.id,
            agent: "build",
            parts: [{ type: "text", text: "Cancel me" }],
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)
        yield* prompt.cancel(session.id)

        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          if (exit.value.info.role === "assistant") {
            expect(exit.value.info.error?.name).toBe("MessageAbortedError")
          }
        }

        const msgs = yield* sessions.messages({ sessionID: session.id })
        const last = msgs.findLast((msg) => msg.info.role === "assistant")
        expect(last?.info.role).toBe("assistant")
        if (last?.info.role === "assistant") {
          expect(last.info.error?.name).toBe("MessageAbortedError")
        }
      }),
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change
)
