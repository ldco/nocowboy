import {
  Effect,
  MessageV2,
  ModelID,
  Session,
  SessionPrompt,
  exists,
  expect,
  it,
  path,
  provideTmpdirServer,
  providerCfg,
  reply,
  routedCfg,
  user,
} from "./prompt-support"

it.live(
  "loop runs a routed turn with the target agent's model and system prompt",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Routed model",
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
        if (result.info.role !== "assistant") return
        expect(result.info.agent).toBe("architect")
        // The routed agent's model, not the caller's `test-test-model`.
        expect(result.info.modelID).toBe(ModelID.make("routed-model"))
        const inputs = yield* llm.inputs
        expect(inputs).toHaveLength(1)
        expect(inputs[0]?.model).toBe("routed-model")
        // ...and its own system prompt.
        expect(JSON.stringify(inputs[0]?.messages)).toContain("acting as the `architect` agent")
        // The routed assignment is model-only: it must never be persisted as a
        // user message. A persisted copy would be restored as "unanswered" after
        // a failed run and re-executed — the 2026-11-10 replay loop.
        const history = yield* sessions.messages({ sessionID: chat.id })
        const userText = history
          .filter((m) => m.info.role === "user")
          .flatMap((m) => m.parts)
          .filter((part): part is typeof part & { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join("\n")
        expect(userText).not.toContain("<routed_task>")
      }),
      { git: true, config: routedCfg },
    ),
  30_000,
)

// nocowboy_change: rights follow the routed agent too. `architect` denies
// `edit` by default, so a write the caller may perform must be refused when the
// turn is routed to architect — and must succeed when routed to `build`.
it.live(
  "loop runs a routed turn with the target agent's permissions",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const permission = [{ permission: "*", pattern: "*", action: "allow" as const }]
        const request = (title: string) =>
          sessions.create({ title, permission }).pipe(
            Effect.flatMap((chat) =>
              prompt
                .prompt({
                  sessionID: chat.id,
                  agent: "build",
                  noReply: true,
                  parts: [{ type: "text", text: "write the probe file" }],
                })
                .pipe(Effect.as(chat)),
            ),
          )

        const denied = yield* request("Routed deny")
        const allowed = yield* request("Routed allow")

        yield* llm.tool("write", { filePath: "architect-probe.txt", content: "denied" })
        yield* llm.text("denied done")
        yield* llm.tool("write", { filePath: "build-probe.txt", content: "allowed" })
        yield* llm.text("allowed done")

        const deniedResult = yield* prompt.loop({ sessionID: denied.id, agentOverride: "architect" })
        expect(deniedResult.info.role).toBe("assistant")
        if (deniedResult.info.role === "assistant") expect(deniedResult.info.agent).toBe("architect")
        const architectMessages = yield* MessageV2.filterCompactedEffect(denied.id)
        const architectWrite = architectMessages.flatMap((m) => m.parts).find((p) => p.type === "tool")
        expect(architectWrite?.type === "tool" ? architectWrite.state.status : undefined).toBe("error")
        expect(yield* Effect.promise(() => Bun.file(path.join(dir, "architect-probe.txt")).exists())).toBe(false)

        const allowedResult = yield* prompt.loop({ sessionID: allowed.id, agentOverride: "worker" })
        expect(allowedResult.info.role).toBe("assistant")
        const buildMessages = yield* MessageV2.filterCompactedEffect(allowed.id)
        const buildWrite = buildMessages.flatMap((m) => m.parts).find((p) => p.type === "tool")
        expect(buildWrite?.type === "tool" ? buildWrite.state.status : undefined).toBe("completed")
        expect(yield* Effect.promise(() => Bun.file(path.join(dir, "build-probe.txt")).exists())).toBe(true)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)
