import {
  Effect,
  Exit,
  Fiber,
  LLM,
  MessageID,
  MessageV2,
  Session,
  SessionID,
  SessionPrompt,
  SessionStatus,
  ToolRegistry,
  addSubtask,
  expect,
  it,
  path,
  provideTmpdirServer,
  providerCfg,
  ref,
  toolPart,
  user,
} from "./prompt-support"

it.live(
  "handleSubtask propagates subagent cost to wrapper message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const registry = yield* ToolRegistry.Service
        const { task } = yield* registry.named()
        const original = task.execute
        // Simulate task tool: create a child session, persist an assistant with cost, return metadata.
        task.execute = (_args, ctx) =>
          Effect.gen(function* () {
            const child = yield* sessions.create({ parentID: ctx.sessionID, title: "subagent" })
            const childAssistant: MessageV2.Assistant = {
              id: MessageID.ascending(),
              role: "assistant",
              parentID: ctx.messageID,
              sessionID: child.id,
              mode: "general",
              agent: "general",
              cost: 0.42,
              path: { cwd: "/tmp", root: "/tmp" },
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: ref.modelID,
              providerID: ref.providerID,
              time: { created: Date.now(), completed: Date.now() },
              finish: "stop",
            }
            yield* sessions.updateMessage(childAssistant)
            yield* ctx.metadata({
              title: "done",
              metadata: { parentSessionId: ctx.sessionID, sessionId: child.id, model: ref, variant: undefined },
            })
            return {
              title: "done",
              metadata: { parentSessionId: ctx.sessionID, sessionId: child.id, model: ref, variant: undefined },
              output: "done",
            }
          })
        yield* Effect.addFinalizer(() => Effect.sync(() => void (task.execute = original)))

        const chat = yield* sessions.create({ title: "Pinned" })
        const msg = yield* user(chat.id, "hello")
        yield* addSubtask(chat.id, msg.id)
        // The loop continues past handleSubtask into a normal LLM step; provide one response to exit.
        yield* llm.text("wrapped")

        yield* prompt.loop({ sessionID: chat.id })

        const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
        const wrapper = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
        expect(wrapper?.info.role).toBe("assistant")
        if (!wrapper || wrapper.info.role !== "assistant") return
        expect(wrapper.info.cost).toBeCloseTo(0.42, 6)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)
// kilocode_change end

it.live(
  "cancel propagates from slash command subtask to child session",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        const msg = yield* user(chat.id, "hello")
        yield* addSubtask(chat.id, msg.id)

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)

        const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
        const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
        const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
        const sessionID = tool?.state.status === "running" ? tool.state.metadata?.sessionId : undefined
        expect(typeof sessionID).toBe("string")
        if (typeof sessionID !== "string") throw new Error("missing child session id")
        const childID = SessionID.make(sessionID)
        expect((yield* status.get(childID)).type).toBe("busy")

        yield* prompt.cancel(chat.id)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)

        expect((yield* status.get(chat.id)).type).toBe("idle")
        expect((yield* status.get(childID)).type).toBe("idle")
      }),
      { git: true, config: providerCfg },
    ),
  10_000,
)

it.live(
  "cancel with queued callers resolves all cleanly",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        yield* user(chat.id, "hello")

        const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.yieldNow // kilocode_change - let the queued caller join without a wall-clock race

        yield* prompt.cancel(chat.id)
        const [exitA, exitB] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
        expect(Exit.isSuccess(exitA)).toBe(true)
        expect(Exit.isSuccess(exitB)).toBe(true)
        if (Exit.isSuccess(exitA) && Exit.isSuccess(exitB)) {
          expect(exitA.value.info.id).toBe(exitB.value.info.id)
        }
      }),
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change - Windows CI can take longer to cancel queued live loops
)
