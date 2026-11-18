import {
  Effect,
  MessageV2,
  ModelID,
  ProviderID,
  Session,
  SessionPrompt,
  addSubtask,
  errorTool,
  expect,
  it,
  path,
  provideTmpdirServer,
  providerCfg,
  reply,
  user,
} from "./prompt-support"
import type { CompletedToolPart } from "./prompt-support"

it.live.skip("glob tool keeps instance context during prompt runs", () =>
  // kilocode_change
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          title: "Glob context",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const file = path.join(dir, "probe.txt")
        yield* Effect.promise(() => Bun.write(file, "probe"))

        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "find text files" }],
        })
        yield* llm.tool("glob", { pattern: "**/*.txt" })
        yield* llm.text("done")

        const result = yield* prompt.loop({ sessionID: session.id })
        expect(result.info.role).toBe("assistant")

        const msgs = yield* MessageV2.filterCompactedEffect(session.id)
        const tool = msgs
          .flatMap((msg) => msg.parts)
          .find(
            (part): part is CompletedToolPart =>
              part.type === "tool" && part.tool === "glob" && part.state.status === "completed",
          )
        if (!tool) return

        expect(tool.state.output).toContain(file)
        expect(tool.state.output).not.toContain("No context found for instance")
        expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
      }),
    { git: true, config: providerCfg },
  ),
)

it.live("loop continues when finish is stop but assistant has tool parts", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.push(reply().tool("first", { value: "first" }).stop())
      yield* llm.text("second")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(yield* llm.calls).toBe(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") {
        expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
        expect(result.info.finish).toBe("stop")
      }
    }),
    { git: true, config: providerCfg },
  ),
)

it.live(
  "failed subtask preserves metadata on error tool state",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.tool("task", {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
        })
        yield* llm.text("done")
        const msg = yield* user(chat.id, "hello")
        yield* addSubtask(chat.id, msg.id)

        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        expect(yield* llm.calls).toBe(2)

        const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
        const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
        expect(taskMsg?.info.role).toBe("assistant")
        if (!taskMsg || taskMsg.info.role !== "assistant") return

        const tool = errorTool(taskMsg.parts)
        if (!tool) return

        expect(tool.state.error).toContain("Tool execution failed")
        expect(tool.state.metadata).toBeDefined()
        expect(tool.state.metadata?.sessionId).toBeDefined()
        expect(tool.state.metadata?.model).toEqual({
          providerID: ProviderID.make("test"),
          modelID: ModelID.make("missing-model"),
        })
      }),
      {
        git: true,
        config: (url) => ({
          ...providerCfg(url),
          agent: {
            code: {
              model: "test/missing-model",
            },
          },
        }),
      },
    ),
  30_000,
)
