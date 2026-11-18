import {
  Effect,
  LLM,
  Session,
  SessionPrompt,
  expect,
  it,
  provideTmpdirServer,
  providerCfg,
  reply,
  seed,
  user,
} from "./prompt-support"

it.live("loop exits immediately when last assistant has stop finish", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* seed(chat.id, { finish: "stop" })

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.finish).toBe("stop")
      expect(yield* llm.calls).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live(
  "loop calls LLM and returns assistant message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        yield* llm.text("world")

        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        const parts = result.parts.filter((p) => p.type === "text")
        expect(parts.some((p) => p.type === "text" && p.text === "world")).toBe(true)
        expect(yield* llm.hits).toHaveLength(1)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// nocowboy_change: `#route:` hands the current turn to another agent. The loop
// must run under the routed agent instead of the agent recorded on the last
// user message, which is what a bare loop restart used to fall back to.
it.live(
  "loop runs an assistant turn under an explicit agent override",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Agent override",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "hand off" }],
        })
        yield* llm.text("routed reply")

        const result = yield* prompt.loop({ sessionID: chat.id, agentOverride: "architect" })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") {
          expect(result.info.agent).toBe("architect")
          const parts = result.parts.filter((p) => p.type === "text")
          expect(parts.some((p) => p.type === "text" && p.text === "routed reply")).toBe(true)
        }
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)
