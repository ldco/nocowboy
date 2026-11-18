import {
  Effect,
  Fiber,
  LLM,
  Question,
  Session,
  SessionPrompt,
  Telemetry,
  expect,
  it,
  mock,
  provideTmpdirServer,
  providerCfg,
  ref,
  reply,
  spyOn,
  waitFor,
} from "./prompt-support"

it.live(
  "review command marks child completions with review telemetry",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const trackSpy = spyOn(Telemetry, "trackLlmCompletion")
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Review telemetry",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })

        // child subagent's first LLM step needs non-zero usage so trackStep fires
        yield* llm.text("review done", { usage: { input: 100, output: 50 } })

        yield* prompt.command({
          sessionID: chat.id,
          command: "review",
          arguments: "",
          agent: "general",
        })

        const tagged = trackSpy.mock.calls
          .map((args) => args[0] as Parameters<typeof Telemetry.trackLlmCompletion>[0])
          .find((p) => p.mode === "review" && p.feature === "code_reviews" && p.command === "review")
        expect(tagged).toBeDefined()
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "accepted suggest tool marks following completion with review telemetry",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const trackSpy = spyOn(Telemetry, "trackLlmCompletion")
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Suggest telemetry",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })

        yield* llm.tool("suggest", {
          suggest: "Run a local review?",
          actions: [{ label: "Review", prompt: "/local-review-uncommitted --focus telemetry" }],
        })
        yield* llm.text("review done", { usage: { input: 100, output: 50 } })

        const fiber = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: ref,
            parts: [{ type: "text", text: "Suggest a review action." }],
          })
          .pipe(Effect.forkChild)
        const question = yield* Question.Service
        const request = yield* waitFor(
          "suggestion request",
          question.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === chat.id))),
        )

        yield* question.reply({ requestID: request.id, answers: [["Review"]] })
        yield* Fiber.join(fiber)

        const tagged = trackSpy.mock.calls
          .map((args) => args[0] as Parameters<typeof Telemetry.trackLlmCompletion>[0])
          .find(
            (p) =>
              p.mode === "review" &&
              p.feature === "code_reviews" &&
              p.command === "local-review-uncommitted" &&
              p.tool === "suggest",
          )
        expect(tagged).toBeDefined()
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)
