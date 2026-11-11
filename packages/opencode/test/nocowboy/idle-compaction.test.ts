//
// Idle compaction — deterministic tests.
//
// The trigger is a clock question, not a wall-clock question: every test passes
// an explicit `now` to `SessionCompaction.idle`, so no test waits minutes and no
// test needs a real 200K-token prompt. Token counts live on the assistant
// message, which is exactly what the production code reads.
//
import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import * as Stream from "effect/Stream"
import { Activity } from "@/nocowboy/session/activity"
import { IdleCompaction } from "@/nocowboy/session/idle-compaction"
import { NoCowboySession } from "@/nocowboy/session"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Image } from "@/image/image"
import { Agent } from "@/agent/agent"
import { LLM } from "@/session/llm"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { SessionCompaction } from "@/session/compaction"
import { Session as SessionNs } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { SessionSummary } from "@/session/summary"
import { ModelID, ProviderID } from "@/provider/schema"
import type { Provider } from "@/provider/provider"
import * as SessionProcessorModule from "@/session/processor"
import { Snapshot } from "@/snapshot"
import { SyncEvent } from "@/sync"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { ProviderTest } from "../fake/provider"
import { TestConfig } from "../fixture/config"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

function createModel(context: number): Provider.Model {
  return ProviderTest.model({
    id: ModelID.make("test-model"),
    providerID: ProviderID.make("test"),
    limit: { context, output: 32_000 },
  })
}

function cfg(overrides: NonNullable<Config.Info["compaction"]> = {}): Config.Info {
  return {
    compaction: {
      auto: true,
      tail_turns: 2,
      preserve_recent_tokens: 8_000,
      idle: {
        idle_ms: 60_000,
        cache_ttl_ms: 60_000,
        threshold_percent: 50,
        subagent_threshold_percent: 90,
      },
      ...overrides,
    },
  } as Config.Info
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure decision tests
// ─────────────────────────────────────────────────────────────────────────────

describe("IdleCompaction.window", () => {
  test("uses the main threshold", () => {
    const model = createModel(200_000)
    expect(
      IdleCompaction.window({
        cfg: cfg({ idle: { threshold_percent: 50 } }),
        model,
        subagent: false,
      }),
    ).toBe(100_000)
  })

  test("returns undefined when the model context limit is unknown", () => {
    expect(
      IdleCompaction.window({
        cfg: cfg(),
        model: createModel(0),
        subagent: false,
      }),
    ).toBeUndefined()
  })

  test("a subagent may lower its window below the parent's", () => {
    const model = createModel(200_000)
    // 20% of 200K = 40K, below the parent's 100K.
    expect(
      IdleCompaction.window({
        cfg: cfg({ idle: { threshold_percent: 50, subagent_threshold_percent: 20 } }),
        model,
        subagent: true,
        parentWindow: 100_000,
      }),
    ).toBe(40_000)
  })

  test("a subagent cannot raise its window above the parent's", () => {
    const model = createModel(200_000)
    // 90% of 200K = 180K would be a raise; the parent's 100K wins.
    expect(
      IdleCompaction.window({
        cfg: cfg({ idle: { threshold_percent: 50, subagent_threshold_percent: 90 } }),
        model,
        subagent: true,
        parentWindow: 100_000,
      }),
    ).toBe(100_000)
  })
})

describe("IdleCompaction.decide", () => {
  const base = {
    enabled: true,
    window: 100_000,
    alreadyCompacted: false,
    lastActivityAt: 1_000,
    now: 61_000,
    idleMs: 60_000,
    tokens: 120_000,
  }

  test("compacts an idle session above the window", () => {
    expect(IdleCompaction.decide(base)).toEqual({ compact: true, reason: "compact" })
  })

  test("does not compact before the idle window elapses", () => {
    expect(IdleCompaction.decide({ ...base, now: 30_000 })).toEqual({ compact: false, reason: "not-idle" })
  })

  test("does not compact below the window", () => {
    expect(IdleCompaction.decide({ ...base, tokens: 50_000 })).toEqual({
      compact: false,
      reason: "below-threshold",
    })
  })

  test("explicitly refuses an unknown context limit", () => {
    expect(IdleCompaction.decide({ ...base, window: undefined })).toEqual({
      compact: false,
      reason: "unknown-context",
    })
    expect(IdleCompaction.decide({ ...base, window: 0 })).toEqual({
      compact: false,
      reason: "unknown-context",
    })
  })

  test("does not compact twice on an already summarized history", () => {
    expect(IdleCompaction.decide({ ...base, alreadyCompacted: true })).toEqual({
      compact: false,
      reason: "already-compacted",
    })
  })

  test("respects compaction.auto === false", () => {
    expect(IdleCompaction.decide({ ...base, enabled: false })).toEqual({ compact: false, reason: "disabled" })
  })
})

describe("IdleCompaction.helpers", () => {
  test("settings default to a five minute window and disable with auto: false", () => {
    expect(IdleCompaction.settings({ cfg: {} as Config.Info })).toEqual({
      enabled: true,
      idleMs: IdleCompaction.DEFAULT_IDLE_COMPACTION_MS,
      cacheTtlMs: IdleCompaction.DEFAULT_PROMPT_CACHE_TTL_MS,
    })
    expect(IdleCompaction.settings({ cfg: { compaction: { auto: false } } as Config.Info }).enabled).toBe(false)
    expect(
      IdleCompaction.settings({ cfg: { compaction: { idle: { enabled: false } } } as Config.Info }).enabled,
    ).toBe(false)
  })

  test("prompt cache expiry is derived from the injected clock", () => {
    expect(IdleCompaction.promptCacheExpired({ lastActivityAt: 1_000, now: 31_000, cacheTtlMs: 30_000 })).toBe(true)
    expect(IdleCompaction.promptCacheExpired({ lastActivityAt: 1_000, now: 29_999, cacheTtlMs: 30_000 })).toBe(false)
    expect(IdleCompaction.promptCacheExpired({ now: 31_000, cacheTtlMs: 30_000 })).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Service integration tests
// ─────────────────────────────────────────────────────────────────────────────

const summaryLayer = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const snapshotLayer = Layer.succeed(
  Snapshot.Service,
  Snapshot.Service.of({
    init: () => Effect.void,
    cleanup: () => Effect.void,
    track: () => Effect.succeed(undefined),
    patch: (hash) => Effect.succeed({ hash, files: [] }),
    restore: () => Effect.void,
    revert: () => Effect.void,
    diff: () => Effect.succeed(""),
    diffFull: () => Effect.succeed([]),
  }),
)

function llm() {
  const queue: Array<
    Stream.Stream<LLM.Event, unknown> | ((input: LLM.StreamInput) => Stream.Stream<LLM.Event, unknown>)
  > = []
  return {
    push(
      stream: Stream.Stream<LLM.Event, unknown> | ((input: LLM.StreamInput) => Stream.Stream<LLM.Event, unknown>),
    ) {
      queue.push(stream)
    },
    layer: Layer.succeed(
      LLM.Service,
      LLM.Service.of({
        stream: (input) => {
          const item = queue.shift() ?? Stream.empty
          const stream = typeof item === "function" ? item(input) : item
          return stream.pipe(Stream.mapEffect((event) => Effect.succeed(event)))
        },
      }),
    ),
  }
}

function reply(text: string) {
  return () =>
    Stream.make(
      { type: "start" } satisfies LLM.Event,
      { type: "text-start", id: "txt-0" } satisfies LLM.Event,
      { type: "text-delta", id: "txt-0", delta: text, text } as LLM.Event,
      { type: "text-end", id: "txt-0" } satisfies LLM.Event,
      {
        type: "finish-step",
        finishReason: "stop",
        rawFinishReason: "stop",
        response: { id: "res", modelId: "test-model", timestamp: new Date() },
        providerMetadata: undefined,
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          inputTokenDetails: {
            noCacheTokens: undefined,
            cacheReadTokens: undefined,
            cacheWriteTokens: undefined,
          },
          outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
        },
      } satisfies LLM.Event,
      {
        type: "finish",
        finishReason: "stop",
        rawFinishReason: "stop",
        totalUsage: {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          inputTokenDetails: {
            noCacheTokens: undefined,
            cacheReadTokens: undefined,
            cacheWriteTokens: undefined,
          },
          outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
        },
      } satisfies LLM.Event,
    )
}

function runtime(input: {
  model: Provider.Model
  config: Config.Info
  llm: Layer.Layer<LLM.Service>
}) {
  const bus = Bus.layer
  const status = SessionStatus.layer.pipe(Layer.provide(bus))
  const processor = SessionProcessorModule.SessionProcessor.layer.pipe(
    Layer.provide(summaryLayer),
    Layer.provide(Image.defaultLayer),
    Layer.provide(status),
    Layer.provide(Activity.defaultLayer),
  )
  return Layer.mergeAll(SessionCompaction.layer.pipe(Layer.provide(processor)), processor, bus, status).pipe(
    Layer.provide(SessionNs.defaultLayer),
    Layer.provide(ProviderTest.fake({ model: input.model }).layer),
    Layer.provide(input.llm),
    Layer.provide(Permission.defaultLayer),
    Layer.provide(Agent.defaultLayer),
    Layer.provide(Activity.defaultLayer),
    Layer.provide(snapshotLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(status),
    Layer.provide(bus),
    Layer.provide(TestConfig.layer({ get: () => Effect.succeed(input.config) })),
    Layer.provide(SyncEvent.defaultLayer),
    Layer.provide(EventV2Bridge.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: false })),
  )
}

function createUserMessage(sessionID: SessionID, text: string) {
  return Effect.gen(function* () {
    const sessions = yield* SessionNs.Service
    const msg = yield* sessions.updateMessage({
      id: MessageID.ascending(),
      role: "user",
      sessionID,
      agent: "build",
      model: ref,
      time: { created: Date.now() },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: msg.id,
      sessionID,
      type: "text",
      text,
    })
    return msg
  })
}

function createAssistantMessage(
  sessionID: SessionID,
  parentID: MessageID,
  dir: string,
  input: { tokens: MessageV2.Assistant["tokens"]; text: string },
) {
  return Effect.gen(function* () {
    const sessions = yield* SessionNs.Service
    const msg = yield* sessions.updateMessage({
      id: MessageID.ascending(),
      role: "assistant",
      sessionID,
      mode: "build",
      agent: "build",
      path: { cwd: dir, root: dir },
      cost: 0,
      tokens: input.tokens,
      modelID: ref.modelID,
      providerID: ref.providerID,
      parentID,
      time: { created: Date.now() },
      finish: "end_turn",
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: msg.id,
      sessionID,
      type: "text",
      text: input.text,
    })
    return msg
  })
}

const tokens = (used: number): MessageV2.Assistant["tokens"] => ({
  input: used,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
})

const it = testEffect(
  Layer.mergeAll(SessionNs.defaultLayer, Activity.defaultLayer, CrossSpawnSpawner.defaultLayer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(RuntimeFlags.layer({ experimentalEventSystem: false }), Config.defaultLayer),
    ),
  ),
)

describe("session.compaction.idle", () => {
  it.instance(
    "compacts an idle 200K+ session and the next turn uses the summary",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionNs.Service
        const activity = yield* Activity.Service
        const compaction = yield* SessionCompaction.Service
        const dir = process.cwd()

        const session = yield* sessions.create({})
        const first = yield* createUserMessage(session.id, "old question")
        yield* createAssistantMessage(session.id, first.id, dir, { tokens: tokens(10_000), text: "old answer" })
        const second = yield* createUserMessage(session.id, "recent question one")
        yield* createAssistantMessage(session.id, second.id, dir, { tokens: tokens(1_000), text: "recent answer one" })
        const third = yield* createUserMessage(session.id, "recent question two")
        yield* createAssistantMessage(session.id, third.id, dir, {
          tokens: tokens(210_000),
          text: "recent answer two",
        })

        yield* activity.touch(session.id)
        const at = (yield* activity.lastActivityAt(session.id))!
        const result = yield* compaction.idle({ sessionID: session.id, now: at + 61_000 })

        expect(result).toEqual({ compacted: true, reason: "compact", cacheExpired: true })

        const messages = yield* sessions.messages({ sessionID: session.id })
        const marker = messages.find(
          (msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "compaction"),
        )
        expect(marker?.info.role).toBe("user")
        const markerPart = marker?.parts.find((part) => part.type === "compaction")
        expect(markerPart?.type).toBe("compaction")
        if (markerPart?.type === "compaction") {
          expect(markerPart.idle).toBe(true)
          expect(markerPart.auto).toBe(true)
        }

        const summary = messages.find((msg) => msg.info.role === "assistant" && msg.info.summary === true)
        expect(summary?.info.role).toBe("assistant")
        if (summary?.info.role === "assistant") {
          expect(summary.info.finish).toBeTruthy()
          expect(summary.parts.some((part) => part.type === "text")).toBe(true)
        }

        // What the next turn actually sends: filterCompacted puts the
        // compaction marker + summary first and drops the summarized head.
        const next = MessageV2.filterCompacted(MessageV2.stream(session.id))
        expect(marker?.info.id).toBeDefined()
        expect(next[0]?.info.id).toBe(marker!.info.id)
        expect(next[1]?.info.role).toBe("assistant")
        expect(next[1]?.info.role === "assistant" ? next[1].info.summary : false).toBe(true)
        expect(next.map((msg) => msg.info.id)).not.toContain(first.id)
        expect(next.map((msg) => msg.info.id)).toContain(third.id)
      }).pipe(
        Effect.provide(
          runtime({
            model: createModel(200_000),
            config: cfg(),
            llm: (() => {
              const stub = llm()
              stub.push(reply("summary of the long conversation"))
              return stub.layer
            })(),
          }),
        ),
      ),
    { git: true },
  )

  it.instance(
    "honours a narrowed window so the idle watcher cannot busy-loop",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionNs.Service
        const activity = yield* Activity.Service
        const compaction = yield* SessionCompaction.Service
        const dir = process.cwd()

        const session = yield* sessions.create({})
        const first = yield* createUserMessage(session.id, "old question")
        yield* createAssistantMessage(session.id, first.id, dir, { tokens: tokens(10_000), text: "old answer" })
        const third = yield* createUserMessage(session.id, "recent question two")
        yield* createAssistantMessage(session.id, third.id, dir, {
          tokens: tokens(210_000),
          text: "recent answer two",
        })

        yield* activity.touch(session.id)
        const at = (yield* activity.lastActivityAt(session.id))!

        // The watcher under memory pressure waits 30 s, not the configured
        // 300 s. With only the wait narrowed, this call said `not-idle` and the
        // loop re-asked immediately: the 2026-11-11 busy loop.
        const narrowed = yield* compaction.idle({ sessionID: session.id, now: at + 31_000, idleMs: 30_000 })
        expect(narrowed.compacted).toBe(true)
      }).pipe(
        Effect.provide(
          runtime({
            model: createModel(200_000),
            config: cfg(),
            llm: (() => {
              const stub = llm()
              stub.push(reply("summary of the long conversation"))
              return stub.layer
            })(),
          }),
        ),
      ),
    { git: true },
  )

  it.instance(
    "reports not-idle before the narrowed window is reached",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionNs.Service
        const activity = yield* Activity.Service
        const compaction = yield* SessionCompaction.Service
        const dir = process.cwd()

        const session = yield* sessions.create({})
        const first = yield* createUserMessage(session.id, "old question")
        yield* createAssistantMessage(session.id, first.id, dir, { tokens: tokens(210_000), text: "old answer" })

        yield* activity.touch(session.id)
        const at = (yield* activity.lastActivityAt(session.id))!

        const early = yield* compaction.idle({ sessionID: session.id, now: at + 5_000, idleMs: 30_000 })
        expect(early).toEqual({ compacted: false, reason: "not-idle" })
      }).pipe(
        Effect.provide(
          runtime({
            model: createModel(200_000),
            config: cfg(),
            llm: (() => llm().layer)(),
          }),
        ),
      ),
    { git: true },
  )

  it.instance(
    "does not compact (and cannot loop) on a model with an unknown context limit",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionNs.Service
        const activity = yield* Activity.Service
        const compaction = yield* SessionCompaction.Service
        const dir = process.cwd()

        const session = yield* sessions.create({})
        const user = yield* createUserMessage(session.id, "huge context")
        yield* createAssistantMessage(session.id, user.id, dir, {
          tokens: tokens(5_000_000),
          text: "answer",
        })
        yield* activity.touch(session.id)
        const at = (yield* activity.lastActivityAt(session.id))!

        const first = yield* compaction.idle({ sessionID: session.id, now: at + 61_000 })
        const second = yield* compaction.idle({ sessionID: session.id, now: at + 10_000_000 })
        expect(first).toEqual({ compacted: false, reason: "unknown-context" })
        expect(second).toEqual({ compacted: false, reason: "unknown-context" })

        const messages = yield* sessions.messages({ sessionID: session.id })
        expect(messages.some((msg) => msg.info.role === "assistant" && msg.info.summary === true)).toBe(false)
        expect(
          messages.some((msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "compaction")),
        ).toBe(false)
      }).pipe(
        Effect.provide(
          runtime({
            model: createModel(0),
            config: cfg(),
            llm: (() => {
              const stub = llm()
              stub.push(reply("should never be called"))
              return stub.layer
            })(),
          }),
        ),
      ),
    { git: true },
  )

  it.instance(
    "a subagent may lower the inherited window",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionNs.Service
        const activity = yield* Activity.Service
        const compaction = yield* SessionCompaction.Service
        const dir = process.cwd()

        const parent = yield* sessions.create({})
        yield* createUserMessage(parent.id, "parent turn")
        const child = yield* sessions.create({})
        NoCowboySession.register({ id: child.id, parentID: parent.id })

        const user = yield* createUserMessage(child.id, "subagent turn")
        yield* createAssistantMessage(child.id, user.id, dir, { tokens: tokens(60_000), text: "answer" })
        yield* activity.touch(child.id)
        const at = (yield* activity.lastActivityAt(child.id))!

        // Parent window 50% = 100K, subagent window 20% = 40K. 60K tokens
        // compact because the subagent narrowed the window; the parent's 100K
        // would have left it alone.
        const result = yield* compaction.idle({ sessionID: child.id, now: at + 61_000 })
        expect(result.compacted).toBe(true)
      }).pipe(
        Effect.provide(
          runtime({
            model: createModel(200_000),
            config: cfg({
              idle: {
                idle_ms: 60_000,
                cache_ttl_ms: 60_000,
                threshold_percent: 50,
                subagent_threshold_percent: 20,
              },
            }),
            llm: (() => {
              const stub = llm()
              stub.push(reply("subagent summary"))
              return stub.layer
            })(),
          }),
        ),
      ),
    { git: true },
  )

  it.instance(
    "a subagent cannot raise the inherited window",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionNs.Service
        const activity = yield* Activity.Service
        const compaction = yield* SessionCompaction.Service
        const dir = process.cwd()

        const parent = yield* sessions.create({})
        yield* createUserMessage(parent.id, "parent turn")
        const child = yield* sessions.create({})
        NoCowboySession.register({ id: child.id, parentID: parent.id })

        const user = yield* createUserMessage(child.id, "subagent turn")
        yield* createAssistantMessage(child.id, user.id, dir, { tokens: tokens(120_000), text: "answer" })
        yield* activity.touch(child.id)
        const at = (yield* activity.lastActivityAt(child.id))!

        // Parent window 50% = 100K, requested subagent window 90% = 180K.
        // 120K compacts only because the parent's 100K clamps the raise; with
        // the requested 180K it would stay below the threshold.
        const result = yield* compaction.idle({ sessionID: child.id, now: at + 61_000 })
        expect(result.compacted).toBe(true)
      }).pipe(
        Effect.provide(
          runtime({
            model: createModel(200_000),
            config: cfg({
              idle: {
                idle_ms: 60_000,
                cache_ttl_ms: 60_000,
                threshold_percent: 50,
                subagent_threshold_percent: 90,
              },
            }),
            llm: (() => {
              const stub = llm()
              stub.push(reply("subagent summary"))
              return stub.layer
            })(),
          }),
        ),
      ),
    { git: true },
  )
})
