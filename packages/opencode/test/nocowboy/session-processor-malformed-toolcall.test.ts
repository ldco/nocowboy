import { NodeFileSystem } from "@effect/platform-node"
import { beforeEach, describe, expect } from "bun:test"
import { Context, Effect, Layer } from "effect"
import * as Stream from "effect/Stream"
import path from "path"
import { Activity } from "@/nocowboy/session/activity"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { Config } from "../../src/config/config"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Image } from "../../src/image/image"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import type { Provider } from "../../src/provider/provider"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Reference } from "../../src/reference/reference"
import { Session } from "../../src/session/session"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionProcessor } from "../../src/session/processor"
import { MessageID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionSummary } from "../../src/session/summary"
import { Snapshot } from "../../src/snapshot"
import { SyncEvent } from "../../src/sync"
import { _resetAllCorrections, MAX_MALFORMED_CORRECTIONS } from "../../src/session/toolcall-recovery"
import { MalformedToolCallError } from "../../src/session/malformed-toolcall"
import * as Log from "@nocowboy/core/util/log"
import * as CrossSpawnSpawner from "@nocowboy/core/cross-spawn-spawner"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

Log.init({ print: false })

const ref = { providerID: ProviderID.make("moonshot"), modelID: ModelID.make("kimi-k2") }

class TestLLM extends Context.Service<TestLLM, { readonly reply: (...items: LLM.Event[]) => Effect.Effect<void> }>()(
  "@test/MalformedToolCallLLM",
) {}

function model(): Provider.Model {
  return {
    id: "kimi-k2",
    providerID: "moonshot",
    name: "Kimi K2",
    limit: { context: 128000, output: 4096 },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "kimi-k2", npm: "@ai-sdk/openai-compatible", url: "https://example.test" },
    options: {},
    headers: {},
    status: "active",
  } as Provider.Model
}

function usage() {
  return { inputTokens: 100, outputTokens: 41, totalTokens: 141 }
}

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const llm = Layer.unwrap(
  Effect.gen(function* () {
    const queue: Stream.Stream<LLM.Event, unknown>[] = []
    const reply = (...items: LLM.Event[]) => {
      queue.push(Stream.make(...items))
      return Effect.void
    }
    return Layer.mergeAll(
      Layer.succeed(
        LLM.Service,
        LLM.Service.of({
          stream: () => queue.shift() ?? Stream.empty,
        }),
      ),
      Layer.succeed(TestLLM, TestLLM.of({ reply })),
    )
  }),
)

const reference = Layer.mock(Reference.Service)({
  init: () => Effect.void,
  list: () => Effect.succeed([]),
  get: () => Effect.succeed(undefined),
  ensure: () => Effect.void,
  contains: () => Effect.succeed(false),
})
const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)
const deps = Layer.mergeAll(
  Activity.defaultLayer,
  Session.defaultLayer,
  Snapshot.defaultLayer,
  AgentSvc.defaultLayer,
  Permission.defaultLayer,
  Plugin.defaultLayer,
  Config.defaultLayer,
  RuntimeFlags.layer(),
  reference,
  summary,
  Image.defaultLayer,
  SyncEvent.defaultLayer,
  EventV2Bridge.defaultLayer,
  status,
  llm,
).pipe(Layer.provideMerge(infra))
const env = SessionProcessor.layer.pipe(Layer.provideMerge(deps), Layer.provide(reference))

const it = testEffect(env)

beforeEach(() => _resetAllCorrections())

function malformedReply(): LLM.Event[] {
  return [
    { type: "start" },
    { type: "start-step" } as LLM.Event,
    {
      type: "finish-step",
      finishReason: "tool-calls",
      usage: usage(),
      providerMetadata: undefined,
    } as LLM.Event,
    { type: "finish" } as LLM.Event,
  ]
}

describe("session processor malformed tool-call self-correct", () => {
  it.effect(
    "re-prompts after a malformed step, then fails with an explicit logged reason",
    () =>
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const test = yield* TestLLM
            const processors = yield* SessionProcessor.Service
            const session = yield* Session.Service
            const chat = yield* session.create({})
            const mdl = model()

            const outcome = yield* Effect.gen(function* () {
              const results: string[] = []
              for (let attempt = 0; attempt <= MAX_MALFORMED_CORRECTIONS; attempt++) {
                yield* test.reply(...malformedReply())
                const parent = yield* session.updateMessage({
                  id: MessageID.ascending(),
                  role: "user",
                  sessionID: chat.id,
                  agent: "code",
                  model: ref,
                  time: { created: Date.now() },
                })
                const msg: MessageV2.Assistant = {
                  id: MessageID.ascending(),
                  role: "assistant",
                  sessionID: chat.id,
                  parentID: parent.id,
                  mode: "code",
                  agent: "code",
                  path: { cwd: path.resolve(dir), root: path.resolve(dir) },
                  cost: 0,
                  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                  modelID: ref.modelID,
                  providerID: ref.providerID,
                  time: { created: Date.now() },
                }
                yield* session.updateMessage(msg)
                const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
                const result = yield* handle.process({
                  user: parent as MessageV2.User,
                  sessionID: chat.id,
                  model: mdl,
                  agent: { name: "code", mode: "primary", permission: [], options: {} } as any,
                  system: [],
                  messages: [],
                  tools: {},
                })
                results.push(result)
                if (result === "stop") {
                  expect((handle.message.error as any)?.data?.message).toContain("Malformed tool call")
                  return results
                }
              }
              return results
            })

            expect(outcome).toEqual(["continue", "continue", "stop"])

            const messages = yield* session.messages({ sessionID: chat.id })
            const corrections = messages.filter(
              (message) =>
                message.info.role === "user" &&
                message.parts.some(
                  (part) => part.type === "text" && part.synthetic && part.text.includes("correct format"),
                ),
            )
            expect(corrections).toHaveLength(MAX_MALFORMED_CORRECTIONS)
          }),
        { git: true },
      ),
    30000,
  )
  it.effect(
    "recovers a malformed tool-call error emitted by the content normalizer",
    () =>
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const test = yield* TestLLM
            const processors = yield* SessionProcessor.Service
            const session = yield* Session.Service
            const chat = yield* session.create({})
            const mdl = model()
            yield* test.reply(
              { type: "start" },
              { type: "start-step" } as LLM.Event,
              {
                type: "error",
                error: new MalformedToolCallError({
                  reason: "content-tool-call",
                  detail: "unterminated JSON tool call",
                }),
              } as LLM.Event,
              { type: "finish" } as LLM.Event,
            )
            const parent = yield* session.updateMessage({
              id: MessageID.ascending(),
              role: "user",
              sessionID: chat.id,
              agent: "code",
              model: ref,
              time: { created: Date.now() },
            })
            const msg: MessageV2.Assistant = {
              id: MessageID.ascending(),
              role: "assistant",
              sessionID: chat.id,
              parentID: parent.id,
              mode: "code",
              agent: "code",
              path: { cwd: path.resolve(dir), root: path.resolve(dir) },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: ref.modelID,
              providerID: ref.providerID,
              time: { created: Date.now() },
            }
            yield* session.updateMessage(msg)
            const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
            const result = yield* handle.process({
              user: parent as MessageV2.User,
              sessionID: chat.id,
              model: mdl,
              agent: { name: "code", mode: "primary", permission: [], options: {} } as any,
              system: [],
              messages: [],
              tools: {},
            })
            expect(result).toBe("continue")
            expect(handle.message.error).toBeUndefined()
            const messages = yield* session.messages({ sessionID: chat.id })
            expect(
              messages.some(
                (message) =>
                  message.info.role === "user" &&
                  message.parts.some(
                    (part) => part.type === "text" && part.synthetic && part.text.includes("correct format"),
                  ),
              ),
            ).toBe(true)
          }),
        { git: true },
      ),
    30000,
  )

})
