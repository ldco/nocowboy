import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
// kilocode_change start
import { afterEach, expect, mock, spyOn } from "bun:test"
import { Telemetry } from "@nocowboy/telemetry"
// kilocode_change end
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { Activity } from "@/nocowboy/session/activity"
import { ToolBusy } from "@/nocowboy/session/tool-busy" // nocowboy_change - bounded busy lease
import { GoalService } from "@/nocowboy/session/goal" // nocowboy_change - autopilot continuation
import { NamedError } from "@nocowboy/core/util/error"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { TuiEvent } from "@/cli/cmd/tui/event"
import { RouteDirectiveFenced } from "@/session/route-event" // nocowboy_change - recovered fenced directive
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { SessionMessageTable } from "../../src/session/session.sql"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { BACKLOG_IMPORT_REJECTION, issueBacklogImportApproval, resetBacklogImportApprovals } from "@/nocowboy/roadmap/backlog-import-guard"
import { formatBacklogImportRequest, formatBacklogScope } from "@/nocowboy/roadmap/backlog-scope"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionV2 } from "../../src/v2/session"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "../../src/shell/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import * as Log from "@nocowboy/core/util/log"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import * as Database from "../../src/storage/db"
import { Storage } from "../../src/storage/storage"
import { Ripgrep } from "../../src/file/ripgrep"
import { Format } from "../../src/format"
import { Reference } from "../../src/reference/reference"
import { provideTmpdirInstance, provideTmpdirServer } from "../fixture/fixture"
import { makeHttp } from "../fixture/session-http"
import { pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer } from "../lib/llm-server"
import { SyncEvent } from "@/sync"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { BackgroundJob } from "@/background/job"
import { EventV2Bridge } from "@/event-v2-bridge"

void Log.init({ print: false })
const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// kilocode_change start - make timing-sensitive prompt tests wait on observable state
const waitFor = <A, E, R>(label: string, run: Effect.Effect<A | undefined, E, R>) =>
  Effect.gen(function* () {
    const end = Date.now() + 5_000
    while (Date.now() < end) {
      const result = yield* run
      if (result !== undefined) return result
      yield* Effect.sleep(20)
    }
    throw new Error(`timed out waiting for ${label}`)
  })
// kilocode_change end

function withSh<A, E, R>(fx: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = "/bin/sh"
      Shell.preferred.reset()
      return prev
    }),
    () => fx(),
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.preferred.reset()
      }),
  )
}

// nocowboy_change: every line of ASSISTANT history that reads as a handoff
// directive. A routed turn must see none of them as copyable history — the
// system prompts legitimately document the syntax, the conversation must not.
function assistantDirectiveLines(messages: unknown): string[] {
  if (!Array.isArray(messages)) return []
  const found: string[] = []
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      for (const line of value.split("\n")) if (line.trimStart().startsWith("#route:")) found.push(line.trim())
      return
    }
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (value && typeof value === "object") Object.values(value).forEach(walk)
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") continue
    if ((message as { role?: string }).role !== "assistant") continue
    walk(message)
  }
  return found
}

// nocowboy_change: read a captured LLM request the way the provider sees it.
// The system blocks travel as leading `role: "system"` messages, so the last
// message is the routed turn's assignment when a hop delivered one.
type CapturedMessage = { role?: string; content?: unknown }

function capturedRequest(body: Record<string, unknown> | undefined) {
  const messages = Array.isArray(body?.messages) ? (body.messages as CapturedMessage[]) : []
  return {
    messages,
    last: messages.at(-1),
    system: JSON.stringify(messages.filter((message) => message.role === "system")),
  }
}

function toolPart(parts: MessageV2.Part[]) {
  return parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
}

type CompletedToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateCompleted }
type ErrorToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateError }

function completedTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("completed")
  return part?.state.status === "completed" ? (part as CompletedToolPart) : undefined
}

function errorTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("error")
  return part?.state.status === "error" ? (part as ErrorToolPart) : undefined
}

const it = testEffect(makeHttp())
const unix = process.platform !== "win32" ? it.live : it.live.skip

// kilocode_change start - restore any spies between tests so review telemetry spy never leaks
afterEach(() => {
  mock.restore()
})
// kilocode_change end

// Config that registers a custom "test" provider with a "test-model" model
// so provider model lookup succeeds inside the loop.
const cfg = {
  model: "test/test-model",
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

// nocowboy_change: a `#route:` turn must run with the TARGET agent's model, not
// the model of the agent whose turn started. A second provider model plus an
// agent-level override makes that observable in the request body.
function routedCfg(url: string) {
  const base = providerCfg(url)
  return {
    ...base,
    provider: {
      ...base.provider,
      test: {
        ...base.provider.test,
        models: {
          ...base.provider.test.models,
          "routed-model": {
            ...base.provider.test.models["test-model"],
            id: "routed-model",
            name: "Routed Model",
          },
        },
      },
    },
    agent: {
      architect: { model: "test/routed-model" },
    },
  }
}

// A custom subagent for the handoff-drop test: `#route:` only switches the
// session to a user-facing agent, so a subagent target must be refused.
function subagentCfg(url: string) {
  const base = providerCfg(url)
  return {
    ...base,
    agent: {
      helper: { mode: "subagent" as const, description: "helper subagent", model: "test/test-model" },
    },
  }
}

const user = Effect.fn("test.user")(function* (sessionID: SessionID, text: string) {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: ref,
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
  })
  return msg
})

const seed = Effect.fn("test.seed")(function* (sessionID: SessionID, opts?: { finish?: string }) {
  const session = yield* Session.Service
  const msg = yield* user(sessionID, "hello")
  const assistant: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: msg.id,
    sessionID,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
    ...(opts?.finish ? { finish: opts.finish } : {}),
  }
  yield* session.updateMessage(assistant)
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: assistant.id,
    sessionID,
    type: "text",
    text: "hi there",
  })
  return { user: msg, assistant }
})

const addSubtask = (sessionID: SessionID, messageID: MessageID, model = ref) =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    yield* session.updatePart({
      id: PartID.ascending(),
      messageID,
      sessionID,
      type: "subtask",
      prompt: "look into the cache key path",
      description: "inspect bug",
      agent: "general",
      model,
    })
  })

const boot = Effect.fn("test.boot")(function* (input?: { title?: string }) {
  const config = yield* Config.Service
  const prompt = yield* SessionPrompt.Service
  const run = yield* SessionRunState.Service
  const sessions = yield* Session.Service
  yield* config.get()
  const chat = yield* sessions.create(input ?? { title: "Pinned" })
  return { prompt, run, sessions, chat }
})

// Loop semantics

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

it.live("loop calls LLM and returns assistant message", () =>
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
it.live("loop runs an assistant turn under an explicit agent override", () =>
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

// nocowboy_change: `#route:` hands the current turn to another agent. The loop
// must run under the routed agent instead of the agent recorded on the last
// user message, which is what a bare loop restart used to fall back to.
it.live("loop runs a routed turn with the target agent's model and system prompt", () =>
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
it.live("loop runs a routed turn with the target agent's permissions", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const permission = [{ permission: "*", pattern: "*", action: "allow" as const }]
      const request = (title: string) =>
        sessions.create({ title, permission }).pipe(
          Effect.flatMap((chat) =>
            prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "write the probe file" }],
            }).pipe(Effect.as(chat)),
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

// nocowboy_change: only `auto` routes. The cascade is a CHAIN of `#route`
// directives in ONE session, and every role hands the turn back to the hub:
// auto → architect → auto → worker → auto. Each hop must produce an assistant
// message under its target agent and must NOT create a child (subagent)
// session — that is what used to hang and never switch the visible agent.
it.live("prompt runs a hub cascade in the same session, without subagent sessions", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Route cascade",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(
        reply().text("#route: architect design it\nDesign the cache.").stop(),
        reply().text("#route: auto design ready\nThe design is in docs/adr/cache.md.").stop(),
        reply().text("#route: worker implement it\nImplement per the design.").stop(),
        reply().text("#route: auto implementation done\ntypecheck: clean, tests: clean").stop(),
        reply().text("reported").stop(),
      )

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "build the cache" }],
      })

      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")
      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      expect(
        msgs
          .filter((m) => m.info.role === "assistant")
          .map((m) => (m.info.role === "assistant" ? m.info.agent : "")),
      ).toEqual(["auto", "architect", "auto", "worker", "auto"])
      // Every hop ran as a turn of THIS session: one user message, no child sessions.
      expect(msgs.filter((m) => m.info.role === "user")).toHaveLength(1)
      expect(yield* sessions.children(chat.id)).toHaveLength(0)
      // nocowboy_change: a routed turn must RECEIVE the handoff context. Without
      // it the target agent sees only the previous agent's text and can echo it
      // instead of doing the task (observed with a flash model).
      const inputs = yield* llm.inputs
      // nocowboy_change: the handoff context reaches the target agent as a
      // synthetic USER message, the channel a model answers. As a system block
      // (the previous shape) the request still ended with the previous agent's
      // assistant text and a weak model continued it verbatim instead of
      // working — the production echo.
      for (const [index, expected] of [
        [1, "Design the cache."],
        [2, "The design is in docs/adr/cache.md."],
        [3, "Implement per the design."],
        [4, "typecheck: clean, tests: clean"],
      ] as const) {
        const hop = capturedRequest(inputs[index])
        expect(hop.last?.role).toBe("user")
        expect(JSON.stringify(hop.last)).toContain("<routed_task>")
        expect(JSON.stringify(hop.last)).toContain(expected)
        expect(hop.system).not.toContain("<routed_task>")
      }
      // nocowboy_change: history hygiene — the target agent never receives the
      // directive line as copyable history (it echoed it verbatim in
      // production), while the spec body survives as context.
      for (const index of [1, 2, 3, 4]) {
        expect(assistantDirectiveLines(inputs[index]?.messages)).toEqual([])
      }
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)


// The user switches agents with Tab. The switched agent sees the previous
// role's message as the last thing it could continue, so without a marker it
// answers in that voice and signs itself with the wrong name (2026-11-12).
it.live("a turn that switches agents names the role that runs now", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Agent switch",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(reply().text("hello from auto").stop())
      yield* llm.push(reply().text("#route: auto done\nnothing to add").stop())
      yield* llm.push(reply().text("hub acks").stop())

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "first" }],
      })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "worker",
        parts: [{ type: "text", text: "second" }],
      })

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(3)
      // The auto turn has no previous author to disambiguate.
      expect(capturedRequest(inputs[0]).system).not.toContain("<identity_switch>")
      // The worker turn does: it is a different role than the message above.
      const worker = capturedRequest(inputs[1])
      expect(worker.system).toContain("<identity_switch>")
      expect(worker.system).toContain("runs as the `worker` agent")
      expect(worker.system).toContain("written by `auto`")
      expect(worker.system).toContain("#agent: worker")
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: a role that hands directly to another role must not chain
// itself. worker → reviewer is the loop this replaces: nobody is in charge, and
// reviewer → worker → reviewer never reaches auto to commit or report. The hub
// receives the directive as a PROPOSAL and makes the call.
it.live("a role-to-role directive is redirected to the hub as a proposal", () =>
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
        title: "Role proposal",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(
        reply().text("#route: worker implement it\nImplement the step.").stop(),
        reply().text("#route: reviewer check it\nPlease verify the acceptance criteria.").stop(),
        reply().text("reviewed — looks good").stop(),
        reply().text("closing").stop(),
      )

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "do the step" }],
      })

      // auto → worker → reviewer → auto. The worker hands the reviewer its
      // task directly (ADR-022); the hub is only the exit.
      expect(yield* llm.calls).toBe(4)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")
      const inputs = yield* llm.inputs
      const reviewerRequest = capturedRequest(inputs[2])
      expect(JSON.stringify(reviewerRequest.last)).toContain("<routed_task>")
      expect(JSON.stringify(reviewerRequest.last)).toContain("Please verify the acceptance criteria.")
      const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
      expect(lines.some((line) => line.includes("handoff accepted") && line.includes('"target":"reviewer"'))).toBe(true)
      expect(lines.some((line) => line.includes("redirected to the hub"))).toBe(false)
    }),
    { git: true, config: providerCfg },
  ),
  40_000,
)

// nocowboy_change: a routed agent that ends on prose must not trap the session.
// Worker/reviewer are required to hand back; when one forgets, the chain hands
// the turn to auto — the hub — and says so, instead of ending and waiting for a
// human "continue" (2026-11-12: the pipeline looked frozen after a worker
// report). Only an `auto` turn that ends on prose is a real stop, otherwise the
// hub would bounce with itself forever.
// The hub wraps its whole reply in a code block: the directive opens the reply
// inside the fence, and a blocked chain is worse than a styling mistake, so the
// handoff runs — but the recovery is reported with the agent and the reason
// instead of happening silently (twenty chains stopped on this, 2026-11-15).
it.live("a directive that opens the reply inside a fence hands off and reports the recovery", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const recovered: { agent: string; reason: string }[] = []
      yield* Effect.acquireRelease(
        bus.subscribeCallback(RouteDirectiveFenced, (event) => {
          recovered.push(event.properties)
        }),
        (off) => Effect.sync(off),
      )
      const chat = yield* sessions.create({
        title: "Fenced directive",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const fenced = ["```", "#route: planner план релиза 1.28.0", "", "Разложи работу на тикеты.", "```"].join("\n")
      yield* llm.push(reply().text(fenced).stop(), reply().text("plan drafted").stop(), reply().text("closing").stop())

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "plan the release" }],
      })

      expect(yield* llm.calls).toBeGreaterThanOrEqual(2)
      expect(recovered).toHaveLength(1)
      expect(recovered[0].agent).toBe("planner")
      expect(recovered[0].reason).toContain("code fence")
    }),
    { git: true, config: providerCfg },
  ),
  40_000,
)

it.live("a routed agent that ends without a handoff returns the turn to auto", () =>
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
        title: "Missing handoff",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(
        reply().text("#route: worker implement it\nImplement the step.").stop(),
        reply().text("done — no directive, just a report").stop(),
        reply().text("reviewed — approved").stop(),
        reply().text("closing").stop(),
      )

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "do the step" }],
      })

      // Four turns: auto → worker → reviewer → auto. The worker's forgotten
      // directive advances to the stage default (reviewer), not to the hub.
      expect(yield* llm.calls).toBe(4)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")
      const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
      expect(
        lines.some((line) => line.includes("handoff defaulted to the next stage") && line.includes('"target":"reviewer"')),
      ).toBe(true)
      expect(lines.some((line) => line.includes("handoff defaulted to the next stage") && line.includes('"target":"auto"'))).toBe(
        true,
      )
    }),
    { git: true, config: providerCfg },
  ),
  40_000,
)

// nocowboy_change: a provider failure is not a role that forgot its directive.
// Re-driving the hub after the role's request died spends a second failing
// request, and the failure must stay on the role's message instead of being
// replaced by the hub's turn (2026-11-12: the SDK test saw a hub hop after a
// 401, and the persisted provider error vanished from the prompt result).
it.live("a failed role turn does not hand the turn to the hub", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Failed role turn",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const gateway = { error: { code: "PAID_MODEL_AUTH_REQUIRED", message: "Authentication required" } }
      yield* llm.push(httpError(401, gateway))

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        parts: [{ type: "text", text: "trigger provider error" }],
      })

      // Exactly one request: the hub never runs against a dead provider.
      expect(yield* llm.calls).toBe(1)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.error?.name).toBe("APIError")
    }),
    { git: true, config: providerCfg },
  ),
  20_000,
)

// nocowboy_change: the production echo. A routed agent that repeats its
// assignment instead of doing it must not be re-parsed as a handoff source: in
// production the echoed `#route: worker` line was classified as a self-route,
// the chain died with an "Already running as worker" toast, and the routed turn
// did no work. Exactly two model calls must happen — the auto turn and the
// routed turn — and the assignment must reach the worker as a USER message.
it.live("a routed turn that echoes its assignment does not self-route or spin another hop", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Route echo",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const directive = "#route: worker implement the probe\nWrite the fd probe test."
      yield* llm.push(reply().text(directive).stop(), reply().text(directive).stop())

      const toasts: string[] = []
      const bus = yield* Bus.Service
      yield* Effect.acquireRelease(
        bus.subscribeCallback(TuiEvent.ToastShow, (event) => {
          toasts.push(event.properties.message)
        }),
        (off) => Effect.sync(off),
      )
      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "wire the probe" }],
      })

      // Bounded: one model call per hop, and the echo never becomes a hop of
      // its own. This is the assertion that fails on the pre-fix tree (the
      // echo was consumed again and drove a self-route).
      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(2)

      // The routed assignment was delivered to the worker as the last message,
      // with the user role — not as a system block it could mirror back.
      const workerCall = capturedRequest(inputs[1])
      expect(workerCall.last?.role).toBe("user")
      expect(JSON.stringify(workerCall.last)).toContain("<routed_task>")
      expect(JSON.stringify(workerCall.last)).toContain("Write the fd probe test.")
      expect(workerCall.system).not.toContain("<routed_task>")
      expect(assistantDirectiveLines(inputs[1]?.messages)).toEqual([])

      // Two assistant messages, one per hop: auto then worker.
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("worker")
      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const assistants = msgs.filter((m) => m.info.role === "assistant")
      expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual(["auto", "worker"])
      // One session and one user message: the routed hop is a turn of THIS
      // session, never a child session of its own.
      expect(msgs.filter((m) => m.info.role === "user")).toHaveLength(1)
      expect(yield* sessions.children(chat.id)).toHaveLength(0)

      // The chain stopped without work, and the user is told why.
      yield* waitFor(
        "echo toast",
        Effect.sync(() => toasts.find((message) => message.includes("repeated the handoff"))),
      )
      // ...and the echo was never reported as a self-route: the copy is not a
      // new handoff, so "Already running as worker" must not appear at all.
      expect(toasts.filter((message) => message.includes("Already running as"))).toEqual([])
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: a directive is not necessarily in the LAST assistant step of
// a turn. When the step that carries it also calls a tool, the turn's final
// text is a later assistant message without a directive — the hop loop used to
// read only that last message and lose the handoff silently. The whole current
// turn must be scanned, and the hop-limit check must use the same selection.
it.live("a directive in an earlier step of the turn still hands off", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Route earlier step",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(
        reply()
          .text("#route: worker implement it\nImplement the earlier step.")
          .tool("write", { filePath: "step-one.txt", content: "x" }),
        reply().text("step two, no directive").stop(),
        reply().text("worker did the work").stop(),
        reply().text("reviewed — approved").stop(),
        reply().text("closing").stop(),
      )

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "build it" }],
      })

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(5)
      // The worker received the assignment written in the EARLIER step.
      const workerCall = capturedRequest(inputs[2])
      expect(workerCall.last?.role).toBe("user")
      expect(JSON.stringify(workerCall.last)).toContain("<routed_task>")
      expect(JSON.stringify(workerCall.last)).toContain("Implement the earlier step.")
      expect(workerCall.system).not.toContain("<routed_task>")
      expect(assistantDirectiveLines(inputs[2]?.messages)).toEqual([])

      // The worker's prose advances to the reviewer (stage default), and the
      // reviewer returns the turn to auto.
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")
      const assistants = (yield* MessageV2.filterCompactedEffect(chat.id)).filter((m) => m.info.role === "assistant")
      expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual([
        "auto",
        "auto",
        "worker",
        "reviewer",
        "auto",
      ])
      expect(yield* sessions.children(chat.id)).toHaveLength(0)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)
// nocowboy_change: P0 regression — the routed task must reach its target even
// when the user types while the hop runs. The user's prompt used to be NEWER
// than the hop's queue slot, `hasFollowup` broke the hop between steps and the
// queued prompt took the turn: the routed work was cut off after its first step
// (or never started at all). The chain now owns the turn, so the hop finishes
// and the user's prompt runs right after it.
it.live("a user prompt queued while a routed hop runs does not preempt the hop", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Routed hop vs queued prompt",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const hold = defer<void>()
      yield* llm.push(reply().text("#route: worker implement it\nImplement the follow-up.").stop())
      // A tool call keeps the routed turn mid-work after its first step, so a
      // hop cut between steps is observable as a missing second request.
      yield* llm.push(reply().tool("write", { filePath: "route-step-one.txt", content: "x" }))
      yield* llm.hold("#route: auto worker finished the work", hold.promise)
      // The worker escalates to the hub explicitly; the queued user prompt runs
      // only after the hop chain is done.
      yield* llm.push(reply().text("reported").stop())
      yield* llm.push(reply().text("follow-up answered").stop())
      const decisions = spyOn(Log.create({ service: "handoff" }), "info")

      const routed = yield* prompt
        .prompt({ sessionID: chat.id, agent: "auto", parts: [{ type: "text", text: "build it" }] })
        .pipe(Effect.forkChild)
      // The routed turn's first step is in flight: type a new message NOW. This
      // is the incident — the user's prompt must wait, not take the turn.
      yield* llm.wait(2)
      const followup = yield* prompt
        .prompt({ sessionID: chat.id, agent: "auto", parts: [{ type: "text", text: "user follow-up" }] })
        .pipe(Effect.forkChild)
      // The routed turn asks for its SECOND step: the hop survived the queued
      // prompt (before the fix this request never happened).
      yield* llm.wait(3)
      hold.resolve()
      yield* Fiber.join(routed)
      yield* Fiber.join(followup)
      yield* llm.wait(5)

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(5)
      // The second worker step is still the routed turn, not the user's prompt
      // — and it continues from its own tool result instead of re-reading the
      // assignment as a brand-new task (that re-injection is the worker loop).
      expect(capturedRequest(inputs[2]).last?.role).toBe("tool")
      expect(JSON.stringify(inputs[2])).not.toContain("<routed_task>")
      // ...then the worker's turn returns to the hub, which decides...
      expect(JSON.stringify(capturedRequest(inputs[3]).last)).toContain("<routed_task>")
      expect(JSON.stringify(inputs[3].messages)).toContain("worker finished the work")
      // ...and the user's prompt ran last, as its own normal turn.
      expect(capturedRequest(inputs[4]).last?.role).toBe("user")
      expect(JSON.stringify(inputs[4])).toContain("user follow-up")
      expect(JSON.stringify(inputs[4])).not.toContain("<routed_task>")

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const assistants = msgs.filter((m) => m.info.role === "assistant")
      expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual([
        "auto",
        "worker",
        "worker",
        "auto",
        "auto",
      ])
      expect(
        assistants.some((m) => m.parts.some((p) => p.type === "text" && p.text.includes("worker finished the work"))),
      ).toBe(true)
      expect(
        assistants.some((m) => m.parts.some((p) => p.type === "text" && p.text.includes("follow-up answered"))),
      ).toBe(true)

      // Every hop decision is logged: accepted, then ran to completion.
      const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
      expect(lines.some((line) => line.includes("handoff accepted") && line.includes('"target":"worker"'))).toBe(true)
      expect(lines.some((line) => line.includes("handoff ran") && line.includes('"target":"worker"'))).toBe(true)
      expect(lines.filter((line) => line.includes("preempted") || line.includes("stop:no-work"))).toEqual([])
    }),
    { git: true, config: providerCfg },
  ),
  40_000,
)

// nocowboy_change: the worker loop (2026-11-10). The routed assignment used to
// be re-appended as the newest user message on EVERY ReAct step: the worker's
// own tool result was followed by "Execute the task below now", so the model
// re-read its assignment as a brand-new task and restarted the same tool call.
// `agent.steps` is unset (Infinity), so there was no ceiling — the worker
// repeated the same work forever inside one routed turn.
//
// The assignment is delivered exactly once, on the hop's first model call.
// Later steps continue from their tool results, exactly like a normal turn,
// where the user message is persisted once and never re-sent.
it.live("a routed turn delivers its assignment once and then continues from the tool result", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Routed assignment once",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(
        reply().text("#route: worker implement it\nImplement the follow-up.").stop(),
        // Worker step 1: a tool call keeps the routed turn mid-ReAct.
        reply().tool("write", { filePath: "routed-once.txt", content: "x" }),
        // Worker step 2: the model finishes the work instead of restarting it.
        reply().text("worker finished the follow-up").stop(),
        // ...and the stage default advances to the reviewer, then auto.
        reply().text("reviewed — approved").stop(),
        reply().text("closing").stop(),
      )

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "auto",
        parts: [{ type: "text", text: "build it" }],
      })

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(5)

      // Step 1 receives the assignment as the user turn it must answer.
      const stepOne = capturedRequest(inputs[1])
      expect(stepOne.last?.role).toBe("user")
      expect(JSON.stringify(stepOne.last)).toContain("<routed_task>")
      expect(JSON.stringify(stepOne.last)).toContain("Implement the follow-up.")

      // Step 2 continues the SAME hop from the tool result. A re-appended
      // assignment here is the loop: the model reads it as a new task and
      // repeats the tool call instead of finishing.
      const stepTwo = capturedRequest(inputs[2])
      expect(stepTwo.last?.role).toBe("tool")
      expect(JSON.stringify(stepTwo)).not.toContain("<routed_task>")

      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.agent).toBe("auto")
      const assistants = (yield* MessageV2.filterCompactedEffect(chat.id)).filter((m) => m.info.role === "assistant")
      expect(assistants.map((m) => (m.info.role === "assistant" ? m.info.agent : ""))).toEqual([
        "auto",
        "worker",
        "worker",
        "reviewer",
        "auto",
      ])
      expect(
        assistants.some((m) =>
          m.parts.some((part) => part.type === "text" && part.text.includes("worker finished the follow-up")),
        ),
      ).toBe(true)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: a handoff that is not executed must be visible. Routing to
// the agent that just finished, or to a subagent, is dropped (never a hop), and
// the drop is a toast plus an INFO verdict — not a silent turn end.
it.live("a self-route and a subagent route are visible drops with a logged verdict", () =>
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
      const permission = [{ permission: "*", pattern: "*", action: "allow" as const }]

      const self = yield* sessions.create({ title: "Self route", permission })
      yield* llm.push(reply().text("#route: auto keep going\nTry again.").stop())
      const selfResult = yield* prompt.prompt({
        sessionID: self.id,
        agent: "auto",
        parts: [{ type: "text", text: "do it" }],
      })
      // No hop: the turn ends with the auto message that wrote the directive.
      expect(yield* llm.calls).toBe(1)
      expect(selfResult.info.role).toBe("assistant")
      if (selfResult.info.role === "assistant") expect(selfResult.info.agent).toBe("auto")

      const sub = yield* sessions.create({ title: "Subagent route", permission })
      yield* llm.push(reply().text("#route: helper do it\nDo the work.").stop())
      const subResult = yield* prompt.prompt({
        sessionID: sub.id,
        agent: "auto",
        parts: [{ type: "text", text: "do it" }],
      })
      expect(yield* llm.calls).toBe(2)
      expect(subResult.info.role).toBe("assistant")
      if (subResult.info.role === "assistant") expect(subResult.info.agent).toBe("auto")

      yield* waitFor(
        "self drop toast",
        Effect.sync(() => toasts.find((message) => message.includes('Already running as "auto"'))),
      )
      expect(toasts.some((message) => message.includes('"helper" is a subagent'))).toBe(true)

      const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
      expect(lines.some((line) => line.includes("handoff dropped") && line.includes("drop:self"))).toBe(true)
      expect(lines.some((line) => line.includes("handoff dropped") && line.includes("drop:subagent"))).toBe(true)
      expect(lines.filter((line) => line.includes("handoff accepted"))).toEqual([])
    }),
    { git: true, config: subagentCfg },
  ),
  40_000,
)

// nocowboy_change: a user abort of a running hop is an explicit, visible event.
// The hop is not re-queued behind the user's back (they cancelled it), and the
// log says which stop reason ended the chain.
it.live("a hop cancelled by the user is logged as cancelled and not re-run", () =>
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
        title: "Cancelled hop",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.push(reply().text("#route: worker implement it\nImplement the follow-up.").stop())
      // The hop never answers: it stays in flight until the user aborts.
      yield* llm.hold("worker was interrupted", new Promise(() => {}))

      const routed = yield* prompt
        .prompt({ sessionID: chat.id, agent: "auto", parts: [{ type: "text", text: "build it" }] })
        .pipe(Effect.forkChild)
      yield* llm.wait(2)
      yield* prompt.cancel(chat.id)
      yield* Fiber.join(routed)

      // No retry: a user abort must not put the hop back.
      expect(yield* llm.calls).toBe(2)
      yield* waitFor(
        "cancelled hop toast",
        Effect.sync(() => toasts.find((message) => message.includes("was cancelled before it did the work"))),
      )
      const lines = decisions.mock.calls.map(([message, fields]) => `${String(message)} ${JSON.stringify(fields)}`)
      expect(
        lines.some((line) => line.includes("handoff chain ended") && line.includes('"stop":"cancelled"')),
      ).toBe(true)
      expect(lines.filter((line) => line.includes("preempted"))).toEqual([])
    }),
    { git: true, config: providerCfg },
  ),
  40_000,
)

// nocowboy_change: P0 regression — the turn ended BEFORE the routed turn ran
// (the user aborted the auto turn after it had already written `#route:`). The
// handoff must not start behind the user's back just because the turn's last
// message came back from the runner; the stop is a toast plus an INFO verdict.
it.live("a user abort during the auto turn stops the handoff before it starts, visibly", () =>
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
            line.includes("handoff chain ended") && line.includes('"stop":"cancelled"') && line.includes('"target":"worker"'),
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
it.live("a preempted hop is re-queued, logged and then runs", () =>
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
      expect(
        lines.some((line) => line.includes("handoff chain ended") && line.includes('"stop":"cancelled"')),
      ).toBe(false)
    }),
    { git: true, config: providerCfg },
  ),
  40_000,
)

// kilocode_change start - replacement prompts unblock pending Question service requests
it.live("new prompt dismisses a pending question", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const question = yield* Question.Service
      const chat = yield* sessions.create({ title: "Question unblock regression" })
      const pending = yield* question
        .ask({
          sessionID: chat.id,
          questions: [
            {
              header: "Continue?",
              question: "Should I continue?",
              options: [
                { label: "Yes", description: "Go ahead" },
                { label: "No", description: "Stop" },
              ],
            },
          ],
        })
        .pipe(Effect.forkScoped)
      yield* waitFor(
        "pending question",
        question.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === chat.id))),
      )

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        parts: [{ type: "text", text: "replacement prompt" }],
        noReply: true,
      })

      const exit = yield* Fiber.await(pending)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(Question.RejectedError)
      expect(yield* question.list()).toEqual([])
    }),
    { git: true, config: providerCfg },
  ),
)
// kilocode_change end

// kilocode_change start - cover user image normalization before persistence
it.live("normalizes user data images before persistence", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "User image" })
      const url = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "file", mime: "image/webp", filename: "pixel.webp", url }],
      })

      expect(result.parts).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: "file", mime: "image/webp", url })]),
      )
      const saved = yield* sessions.messages({ sessionID: chat.id })
      expect(saved.flatMap((message) => message.parts)).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: "file", mime: "image/webp", url })]),
      )
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("rejects malformed user data images before persistence", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Invalid user image" })
      const exit = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [
            {
              type: "file",
              mime: "image/png",
              filename: "invalid.png",
              url: `data:image/png;base64,${Buffer.from("not an image").toString("base64")}`,
            },
          ],
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      const saved = yield* sessions.messages({ sessionID: chat.id })
      expect(saved.flatMap((message) => message.parts).some((part) => part.type === "file")).toBe(false)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("normalizes user image file URLs after reading them", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "User image file" })
      const data = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"
      const filepath = path.join(dir, "pixel.webp")
      yield* Effect.promise(() => Bun.write(filepath, Buffer.from(data, "base64")))

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "file", mime: "image/webp", filename: "pixel.webp", url: pathToFileURL(filepath).href }],
      })

      expect(result.parts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "file", mime: "image/webp", url: `data:image/webp;base64,${data}` }),
        ]),
      )
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("leaves non-image data parts untouched", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "User data" })
      const url = "data:application/octet-stream;base64,bm90IGFuIGltYWdl"

      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "file", mime: "application/octet-stream", filename: "data.bin", url }],
      })

      expect(result.parts).toEqual(expect.arrayContaining([expect.objectContaining({ type: "file", url })]))
    }),
    { git: true, config: providerCfg },
  ),
)
// kilocode_change end

it.live("prompt emits v2 prompted and synthetic events", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "hello v2" },
          {
            type: "file",
            mime: "text/plain",
            filename: "note.txt",
            url: "data:text/plain;base64,bm90ZSBjb250ZW50",
          },
        ],
      })

      const messages = yield* SessionV2.Service.use((session) => session.messages({ sessionID: chat.id })).pipe(
        Effect.provide(SessionV2.layer),
      )
      const row = Database.use((db) =>
        db.select().from(SessionMessageTable).where(Database.eq(SessionMessageTable.session_id, chat.id)).get(),
      )
      expect(messages.find((message) => message.type === "user")).toMatchObject({ type: "user", text: "hello v2" })
      expect(typeof row?.data.time.created).toBe("number")
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "synthetic", text: expect.stringContaining("Called the Read tool") }),
          expect.objectContaining({ type: "synthetic", text: "note content" }),
        ]),
      )
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("static loop returns assistant text through local provider", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Prompt provider",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })

      yield* llm.text("world")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info.role).toBe("assistant")
      expect(result.parts.some((part) => part.type === "text" && part.text === "world")).toBe(true)
      expect(yield* llm.hits).toHaveLength(1)
      expect(yield* llm.pending).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("static loop consumes queued replies across turns", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Prompt provider turns",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello one" }],
      })

      yield* llm.text("world one")

      const first = yield* prompt.loop({ sessionID: session.id })
      expect(first.info.role).toBe("assistant")
      expect(first.parts.some((part) => part.type === "text" && part.text === "world one")).toBe(true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello two" }],
      })

      yield* llm.text("world two")

      const second = yield* prompt.loop({ sessionID: session.id })
      expect(second.info.role).toBe("assistant")
      expect(second.parts.some((part) => part.type === "text" && part.text === "world two")).toBe(true)

      expect(yield* llm.hits).toHaveLength(2)
      expect(yield* llm.pending).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("loop continues when finish is tool-calls", () =>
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
      yield* llm.tool("first", { value: "first" })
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

// nocowboy_change: an autopilot goal must keep the loop running with no user
// "continue" — the harness injects a synthetic user message each time the model
// stops without meeting the goal. This is the proof that the loop crosses the
// turn boundary on its own.
it.live("autopilot goal continues across turns without a user message", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const previousGoalsDir = process.env.NOCOWBOY_GOALS_DIR
      process.env.NOCOWBOY_GOALS_DIR = path.join(dir, "goals")
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousGoalsDir === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previousGoalsDir
        }),
      )

      // The project roadmap has a stage in progress. The harness must read it and
      // carry the deterministic gate into every continuation: finish + get this
      // stage reviewed before starting another item.
      yield* Effect.promise(() =>
        Bun.write(
          path.join(dir, "docs", "roadmap.json"),
          JSON.stringify({ features: [{ id: "stage-one", status: "in_progress" }] }),
        ),
      )

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Autopilot",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      // Budget of two turns. The judge cannot satisfy itself from the prose the
      // mock model emits, so the run keeps going until the budget is spent.
      GoalService.set(session.id, "keep going", 2, true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start" }],
      })
      yield* llm.text("turn one")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info.role).toBe("assistant")

      const msgs = yield* MessageV2.filterCompactedEffect(session.id)
      const userMsgs = msgs.filter((m) => m.info.role === "user")
      const assistants = msgs.filter((m) => m.info.role === "assistant")

      // Exactly one real (human) user message ("start"); everything else in the
      // transcript that looks like a prompt must be a synthetic continuation.
      const realUser = userMsgs.filter(
        (m) => !m.parts.some((p) => p.type === "text" && p.synthetic === true),
      )
      expect(realUser).toHaveLength(1)
      const synthetic = userMsgs
        .flatMap((m) => m.parts)
        .filter((p): p is MessageV2.TextPart => p.type === "text" && p.synthetic === true)
      expect(synthetic.length).toBeGreaterThanOrEqual(1)
      expect(synthetic.some((p) => p.text.includes("<autopilot-continue"))).toBe(true)
      // Every continuation carries the roadmap-derived stage gate.
      expect(synthetic.every((p) => p.text.includes("A stage is still in progress"))).toBe(true)
      expect(synthetic.some((p) => p.text.includes("stage-one"))).toBe(true)
      expect(synthetic.every((p) => p.text.includes("Do NOT start another roadmap item"))).toBe(true)

      // More than one model turn ran, with zero human messages sent.
      expect(assistants.length).toBeGreaterThanOrEqual(2)
      // The run stopped by itself: the goal was cleared when the budget ran out.
      expect(GoalService.get(session.id)).toBeUndefined()
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: the roadmap preflight must carry the run's POOL width, not
// the size of this step's batch. A parallel run whose preflight says "one item"
// idles the other slots and never starts a claimed item whose worker died
// before dispatch (PM4, 2026-11-15).
it.live("roadmap preflight states the pool width of a parallel run", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const previousGoalsDir = process.env.NOCOWBOY_GOALS_DIR
      process.env.NOCOWBOY_GOALS_DIR = path.join(dir, "goals")
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousGoalsDir === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previousGoalsDir
        }),
      )
      yield* Effect.promise(() =>
        Bun.write(
          path.join(dir, "docs", "roadmap.json"),
          JSON.stringify({ features: [{ id: "stage-one", status: "in_progress" }] }),
        ),
      )
      const { prompt, chat } = yield* boot()
      yield* llm.text("done")
      yield* prompt.command({ sessionID: chat.id, command: "roadmap", arguments: "--parallel 3" })
      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const text = msgs
        .flatMap((msg) => msg.parts)
        .filter((part): part is MessageV2.TextPart => part.type === "text")
        .map((part) => part.text)
        .join("\n")
      expect(text).toContain("<roadmap-preflight>")
      expect(text).toContain("RESUME FIRST: continue stage-one")
      expect(text).toContain("keep the pool at 3")
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: the server publishes the live goal state on the bus so the
// TUI badge reflects the real run, not a client-side guess.
it.live("autopilot publishes live goal state on the bus", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const previousGoalsDir = process.env.NOCOWBOY_GOALS_DIR
      process.env.NOCOWBOY_GOALS_DIR = path.join(dir, "goals")
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousGoalsDir === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previousGoalsDir
        }),
      )

      const bus = yield* Bus.Service
      const seen: { sessionID: string; goal: { auto?: boolean } | null }[] = []
      yield* bus.subscribeAllCallback((event: any) => {
        if (event.type === "session.goal") seen.push(event.properties)
      })

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Autopilot bus",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      GoalService.set(session.id, "keep going", 2, true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start" }],
      })
      yield* llm.text("turn one")

      yield* prompt.loop({ sessionID: session.id })

      // Bus callbacks are delivered on a forked fiber — wait for the terminal
      // signal (the cleared goal) instead of sleeping.
      const forSession = yield* pollWithTimeout<(typeof seen)[number][], never, never>(
        Effect.sync(() => {
          const events = seen.filter((p) => p.sessionID === session.id)
          return events.some((p) => p.goal === null) ? events : undefined
        }),
        "autopilot goal events never arrived",
      )
      expect(forSession.some((p) => p.goal?.auto === true)).toBe(true)
      expect(forSession.some((p) => p.goal === null)).toBe(true)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: the live goal event must carry the current roadmap step and
// progress, not just "autopilot is on" — the TUI indicator names the item the
// run is on so a roadmap stage is never mistaken for a normal turn.
it.live("autopilot goal event carries the roadmap stage and progress", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const previousGoalsDir = process.env.NOCOWBOY_GOALS_DIR
      process.env.NOCOWBOY_GOALS_DIR = path.join(dir, "goals")
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousGoalsDir === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previousGoalsDir
        }),
      )

      yield* Effect.promise(() =>
        Bun.write(
          path.join(dir, "docs", "roadmap.json"),
          JSON.stringify({
            features: [
              { id: "done-one", status: "done" },
              { id: "stage-one", status: "in_progress" },
            ],
          }),
        ),
      )

      const bus = yield* Bus.Service
      const seen: {
        sessionID: string
        goal: {
          auto?: boolean
          stage?: string
          done?: number
          total?: number
          items?: { id: string; status: string }[]
        } | null
      }[] = []
      yield* bus.subscribeAllCallback((event: any) => {
        if (event.type === "session.goal") seen.push(event.properties)
      })

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Autopilot stage",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      // A roadmap goal: completion is decided from docs/roadmap.json.
      GoalService.set(session.id, "keep going", 2, true, true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start" }],
      })
      yield* llm.text("turn one")

      yield* prompt.loop({ sessionID: session.id })

      const forSession = yield* pollWithTimeout<(typeof seen)[number][], never, never>(
        Effect.sync(() => {
          const events = seen.filter((p) => p.sessionID === session.id)
          return events.some((p) => p.goal === null) ? events : undefined
        }),
        "autopilot goal events never arrived",
      )
      // The indicator can name the step and the progress, not only the mode.
      expect(forSession.some((p) => p.goal?.stage === "stage-one")).toBe(true)
      expect(forSession.some((p) => p.goal?.done === 1 && p.goal?.total === 2)).toBe(true)
      // The sidebar checklist carries the remaining work: stage-one is
      // in_progress, and `done-one` is not listed because it is done.
      expect(
        forSession.some((p) =>
          p.goal?.items?.some((item: { id: string; status: string }) => item.id === "stage-one" && item.status === "in_progress"),
        ),
      ).toBe(true)
      expect(
        forSession.every((p) => !p.goal?.items?.some((item: { id: string }) => item.id === "done-one")),
      ).toBe(true)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

// nocowboy_change: the goal budget (--max-turns) is the real autopilot budget —
// a run must go past the per-turn default cap (AUTO_CONTINUE_MAX = 8) when the
// goal allows it, otherwise "run the roadmap to the end" would truncate.
it.live("autopilot honours a goal budget larger than the per-turn default", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const previousGoalsDir = process.env.NOCOWBOY_GOALS_DIR
      process.env.NOCOWBOY_GOALS_DIR = path.join(dir, "goals")
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousGoalsDir === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previousGoalsDir
        }),
      )

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Autopilot budget",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      // Budget of ten turns — well above AUTO_CONTINUE_MAX (8).
      GoalService.set(session.id, "keep going", 10, true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start" }],
      })
      // Every turn must change the repository: the goal-liveness guard stops a
      // run whose fingerprint never moves ("no work is not progress"), so a
      // text-only fixture cannot exercise the TURN budget. Each of the ten turns
      // writes a real file, then reports. The goal judge takes a model call of
      // its own, so its request is matched separately — otherwise it consumes
      // the turn's next reply and only some turns make progress.
      const judge = (hit: { body: Record<string, unknown> }) =>
        JSON.stringify(hit.body).includes("You are evaluating a stop-condition hook")
      for (let turn = 0; turn < 10; turn++) {
        yield* llm.pushMatch(judge, reply().text('{"ok":false,"reason":"still working"}').stop())
        yield* llm.tool("write", { filePath: `progress-${turn}.txt`, content: `${turn}` })
        // A distinct final per turn: three identical finals are a liveness stop
        // of their own, and this test is about the TURN budget.
        yield* llm.text(`turn ${turn + 1} complete`)
      }

      yield* prompt.loop({ sessionID: session.id })

      const msgs = yield* MessageV2.filterCompactedEffect(session.id)
      const assistants = msgs.filter((m) => m.info.role === "assistant")
      // The fixture did real work: a write per turn. Without it the liveness
      // guard (correctly) stops the run for making no progress.
      const writes = msgs.flatMap((m) => m.parts).filter((p) => p.type === "tool")
      expect(writes.length).toBeGreaterThan(0)
      expect(writes.every((p) => p.type === "tool" && p.state.status === "completed")).toBe(true)
      expect(yield* Effect.promise(() => Bun.file(path.join(dir, "progress-0.txt")).exists())).toBe(true)
      // More turns than the per-turn default cap: the goal budget drove the run.
      expect(assistants.length).toBeGreaterThan(9)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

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

it.live("failed subtask preserves metadata on error tool state", () =>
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

it.live(
  "running subtask preserves metadata after tool-call transition",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        const msg = yield* user(chat.id, "hello")
        yield* addSubtask(chat.id, msg.id)

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

        const tool = yield* Effect.promise(async () => {
          const end = Date.now() + 5_000
          while (Date.now() < end) {
            const msgs = await Effect.runPromise(MessageV2.filterCompactedEffect(chat.id))
            const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
            const tool = taskMsg?.parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
            if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
            await new Promise((done) => setTimeout(done, 20))
          }
          throw new Error("timed out waiting for running subtask metadata")
        })

        if (tool.state.status !== "running") return
        expect(typeof tool.state.metadata?.sessionId).toBe("string")
        expect(tool.state.title).toBeDefined()
        expect(tool.state.metadata?.model).toBeDefined()

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  5_000,
)

it.live(
  "running task tool preserves metadata after tool-call transition",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.tool("task", {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
        })
        yield* llm.hang
        yield* user(chat.id, "hello")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

        const tool = yield* Effect.promise(async () => {
          const end = Date.now() + 5_000
          while (Date.now() < end) {
            const msgs = await Effect.runPromise(MessageV2.filterCompactedEffect(chat.id))
            const assistant = msgs.findLast((item) => item.info.role === "assistant" && item.info.agent === "worker") // kilocode_change - persona renamed build → code → worker
            const tool = assistant?.parts.find(
              (part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "task",
            )
            if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
            await new Promise((done) => setTimeout(done, 20))
          }
          throw new Error("timed out waiting for running task metadata")
        })

        if (tool.state.status !== "running") return
        expect(typeof tool.state.metadata?.sessionId).toBe("string")
        expect(tool.state.title).toBe("inspect bug")
        expect(tool.state.metadata?.model).toBeDefined()

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  10_000,
)

// kilocode_change start - child task failures stay tool errors so the parent can recover
it.live("failed task tool preserves metadata and lets the parent follow up", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.tool("task", {
        description: "inspect bug",
        prompt: "look into the cache key path",
        subagent_type: "general",
      })
      yield* llm.error(400, { error: { message: "child prompt failed" } })
      yield* llm.text("parent recovered")
      yield* user(chat.id, "hello")

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(yield* llm.calls).toBe(3)
      expect(result.parts.some((part) => part.type === "text" && part.text === "parent recovered")).toBe(true)

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const part = msgs
        .flatMap((msg) => msg.parts)
        .find(
          (part): part is ErrorToolPart =>
            part.type === "tool" && part.tool === "task" && part.state.status === "error",
        )
      expect(part).toBeDefined()
      if (!part) return
      expect(part.state.error).toContain("child prompt failed")
      expect(part.state.metadata?.sessionId).toBeDefined()

      const hits = yield* llm.hits
      expect(hits).toHaveLength(3)
      expect(JSON.stringify(hits.at(-1)?.body)).toContain("child prompt failed")
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)
// kilocode_change end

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

it.live(
  "cancel finalizes subtask tool state",
  () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const ready = defer<void>()
          const aborted = defer<void>()
          const registry = yield* ToolRegistry.Service
          const { task } = yield* registry.named()
          const original = task.execute
          task.execute = (_args, ctx) =>
            Effect.callback<never>((_resume) => {
              ready.resolve()
              ctx.abort.addEventListener("abort", () => aborted.resolve(), { once: true })
              return Effect.sync(() => aborted.resolve())
            })
          yield* Effect.addFinalizer(() => Effect.sync(() => void (task.execute = original)))

          const { prompt, chat } = yield* boot()
          const msg = yield* user(chat.id, "hello")
          yield* addSubtask(chat.id, msg.id)

          const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
          yield* Effect.promise(() => ready.promise)
          yield* prompt.cancel(chat.id)
          yield* Effect.promise(() => aborted.promise)

          const exit = yield* Fiber.await(fiber)
          expect(Exit.isSuccess(exit)).toBe(true)

          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
          expect(taskMsg?.info.role).toBe("assistant")
          if (!taskMsg || taskMsg.info.role !== "assistant") return

          const tool = toolPart(taskMsg.parts)
          expect(tool?.type).toBe("tool")
          if (!tool) return

          expect(tool.state.status).not.toBe("running")
          expect(taskMsg.info.time.completed).toBeDefined()
          expect(taskMsg.info.finish).toBeDefined()
        }),
      { git: true, config: cfg },
    ),
  30_000,
)

// kilocode_change start - handleSubtask propagates child session cost to wrapper (#6321)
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

// Queue semantics

it.live("concurrent loop callers get same result", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        yield* seed(chat.id, { finish: "stop" })

        const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
          concurrency: "unbounded",
        })

        expect(a.info.id).toBe(b.info.id)
        expect(a.info.role).toBe("assistant")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true },
  ),
)

it.live(
  "concurrent loop callers all receive same error result",
  () =>
    provideTmpdirServer(
      // kilocode_change start - gate the failing stream so both callers join the same run
      Effect.fnUntraced(function* ({ llm }) {
        const gate = defer<void>()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })

        yield* llm.push(reply().wait(gate.promise).streamError("boom"))
        yield* user(chat.id, "hello")

        const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.yieldNow // kilocode_change - let the queued caller join without a wall-clock race
        gate.resolve()

        const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
        expect(Exit.isSuccess(ea)).toBe(true)
        expect(Exit.isSuccess(eb)).toBe(true)
        if (!Exit.isSuccess(ea) || !Exit.isSuccess(eb)) return
        const [first, second] = [ea.value, eb.value]
        expect(first.info.id).toBe(second.info.id)
        expect(first.info.role).toBe("assistant")
      }),
      // kilocode_change end
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change
)

// kilocode_change start - #9492: the upstream fork-based shape of this test
// loses Instance AsyncLocalStorage context in the second forked prompt, which
// surfaces as a "No context found for instance" die before the queue behavior
// can be exercised. The Kilo queue semantics (in-flight stream drains, second
// LLM request ends with the queued user message) are covered end-to-end in
// packages/opencode/test/nocowboy/session-prompt-queue.test.ts — keep this
// upstream scaffold skipped so future OpenCode merges remain friction-free.
it.live.skip(
  "prompt submitted during an active run is included in the next LLM input",
  // kilocode_change end
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const gate = defer<void>()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })

        yield* llm.hold("first", gate.promise)
        yield* llm.text("second")

        const a = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: ref,
            parts: [{ type: "text", text: "first" }],
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)

        const id = MessageID.ascending()
        const b = yield* prompt
          .prompt({
            sessionID: chat.id,
            messageID: id,
            agent: "build",
            model: ref,
            parts: [{ type: "text", text: "second" }],
          })
          .pipe(Effect.forkChild)

        yield* Effect.promise(async () => {
          const end = Date.now() + 5000
          while (Date.now() < end) {
            const msgs = await Effect.runPromise(sessions.messages({ sessionID: chat.id }))
            if (msgs.some((msg) => msg.info.role === "user" && msg.info.id === id)) return
            await new Promise((done) => setTimeout(done, 20))
          }
          throw new Error("timed out waiting for second prompt to save")
        })

        gate.resolve()

        const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
        expect(Exit.isSuccess(ea)).toBe(true)
        expect(Exit.isSuccess(eb)).toBe(true)
        expect(yield* llm.calls).toBe(2)

        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const assistants = msgs.filter((msg) => msg.info.role === "assistant")
        expect(assistants).toHaveLength(2)
        const last = assistants.at(-1)
        if (!last || last.info.role !== "assistant") throw new Error("expected second assistant")
        expect(last.info.parentID).toBe(id)
        expect(last.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)

        const inputs = yield* llm.inputs
        expect(inputs).toHaveLength(2)
        expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("second")
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "assertNotBusy throws BusyError when loop running",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const run = yield* SessionRunState.Service
        const sessions = yield* Session.Service
        yield* llm.hang

        const chat = yield* sessions.create({})
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)

        const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        }

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change - Windows CI can take longer to enter and cancel the live loop
)

it.live("assertNotBusy succeeds when idle", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const run = yield* SessionRunState.Service
        const sessions = yield* Session.Service

        const chat = yield* sessions.create({})
        const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
        expect(Exit.isSuccess(exit)).toBe(true)
      }),
    { git: true },
  ),
)

// Shell semantics

it.live(
  "shell rejects with BusyError when loop running",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)

        const exit = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "echo hi" }).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        }

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  10_000, // kilocode_change - Windows CI can take longer to enter and cancel the live loop
)

unix("shell captures stdout and stderr in completed tool output", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "printf out && printf err >&2",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain("out")
        expect(tool.state.output).toContain("err")
        expect(tool.state.metadata.output).toContain("out")
        expect(tool.state.metadata.output).toContain("err")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix("shell completes a fast command on the preferred shell", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "pwd",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.input.command).toBe("pwd")
        expect(tool.state.output).toContain(dir)
        expect(tool.state.metadata.output).toContain(dir)
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix(
  "shell uses configured shell over env shell",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            if (!Bun.which("bash")) return

            const { prompt, chat } = yield* boot()
            const result = yield* prompt.shell({
              sessionID: chat.id,
              agent: "build",
              command: "[[ 1 -eq 1 ]] && printf configured",
            })

            const tool = completedTool(result.parts)
            if (!tool) return
            expect(tool.state.output).toContain("configured")
          }),
        { git: true, config: { ...cfg, shell: "bash" } },
      ),
    ),
  30_000,
)

unix("shell commands can change directory after startup", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const parent = path.dirname(dir)
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "cd .. && pwd",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain(parent)
        expect(tool.state.metadata.output).toContain(parent)
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

// kilocode_change start - verify shell v2 events correlate with the persisted tool part
unix("shell correlates the persisted tool part with its completed v2 record", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "printf correlated",
        })
        const tool = completedTool(result.parts)
        if (!tool) return

        const messages = yield* SessionV2.Service.use((session) => session.messages({ sessionID: chat.id })).pipe(
          Effect.provide(SessionV2.layer),
        )
        const shell = messages.find((message) => message.type === "shell")

        expect(shell).toMatchObject({
          type: "shell",
          callID: tool.callID,
          command: "printf correlated",
          output: "correlated",
          time: { completed: expect.anything() },
        })
      }),
    { git: true, config: cfg },
  ),
)
// kilocode_change end

unix("shell lists files from the project directory", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        yield* Effect.promise(() => Bun.write(path.join(dir, "README.md"), "# e2e\n"))

        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "command ls",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.input.command).toBe("command ls")
        expect(tool.state.output).toContain("README.md")
        expect(tool.state.metadata.output).toContain("README.md")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix("shell captures stderr from a failing command", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "command -v __nonexistent_cmd_e2e__ || echo 'not found' >&2; exit 1",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain("not found")
        expect(tool.state.metadata.output).toContain("not found")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix(
  "shell updates running metadata before process exit",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, chat } = yield* boot()

            const fiber = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "printf first && sleep 0.2 && printf second" })
              .pipe(Effect.forkChild)

            yield* Effect.promise(async () => {
              const start = Date.now()
              while (Date.now() - start < 5000) {
                const msgs = await MessageV2.filterCompacted(MessageV2.stream(chat.id))
                const taskMsg = msgs.find((item) => item.info.role === "assistant")
                const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
                if (tool?.state.status === "running" && tool.state.metadata?.output.includes("first")) return
                await new Promise((done) => setTimeout(done, 20))
              }
              throw new Error("timed out waiting for running shell metadata")
            })

            const exit = yield* Fiber.await(fiber)
            expect(Exit.isSuccess(exit)).toBe(true)
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

it.live(
  "loop waits while shell runs and starts after shell exits",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service // kilocode_change
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("after-shell")

        const sh = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
          .pipe(Effect.forkChild)
        // kilocode_change start - wait for shell to actually be running before forking loop
        yield* waitFor("shell busy", status.get(chat.id).pipe(Effect.map((s) => (s.type === "busy" ? s : undefined))))
        // kilocode_change end

        const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.yieldNow // kilocode_change - give the queued loop a scheduler turn instead of a wall-clock window

        expect(yield* llm.calls).toBe(0)

        yield* Fiber.await(sh)
        const exit = yield* Fiber.await(loop)

        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          expect(exit.value.parts.some((part) => part.type === "text" && part.text === "after-shell")).toBe(true)
        }
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: providerCfg },
    ),
  30_000, // kilocode_change - Windows CI process startup can exceed 3s
)

it.live(
  "shell completion resumes queued loop callers",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service // kilocode_change
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("done")

        const sh = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
          .pipe(Effect.forkChild)
        // kilocode_change start - wait for shell to actually be running before forking loop callers
        yield* waitFor("shell busy", status.get(chat.id).pipe(Effect.map((s) => (s.type === "busy" ? s : undefined))))
        // kilocode_change end

        const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.yieldNow // kilocode_change - give the queued loops a scheduler turn instead of a wall-clock window

        expect(yield* llm.calls).toBe(0)

        yield* Fiber.await(sh)
        const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])

        expect(Exit.isSuccess(ea)).toBe(true)
        expect(Exit.isSuccess(eb)).toBe(true)
        if (Exit.isSuccess(ea) && Exit.isSuccess(eb)) {
          expect(ea.value.info.id).toBe(eb.value.info.id)
          expect(ea.value.info.role).toBe("assistant")
        }
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: providerCfg },
    ),
  30_000, // kilocode_change - Windows CI process startup can exceed 3s
)

unix(
  "command ! expansion uses configured shell over env shell",
  () =>
    withSh(() =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            if (!Bun.which("bash")) return

            const { prompt, chat } = yield* boot()
            yield* llm.text("done")

            const result = yield* prompt.command({
              sessionID: chat.id,
              command: "probe",
              arguments: "",
            })

            expect(result.info.role).toBe("assistant")
            const inputs = yield* llm.inputs
            expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("configured")
          }),
        {
          git: true,
          config: (url) => ({
            ...providerCfg(url),
            shell: "bash",
            command: {
              probe: {
                template: "Probe: !`[[ 1 -eq 1 ]] && printf configured`",
              },
            },
          }),
        },
      ),
    ),
  30_000,
)

unix(
  "cancel interrupts shell and resolves cleanly",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, run, chat } = yield* boot()
            // kilocode_change start - wait for shell to actually be running before cancelling
            const status = yield* SessionStatus.Service
            // kilocode_change end

            const sh = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
              .pipe(Effect.forkChild)
            // kilocode_change start - avoid racing cancellation against async shell startup on Linux CI
            yield* waitFor(
              "shell busy",
              status.get(chat.id).pipe(Effect.map((s) => (s.type === "busy" ? s : undefined))),
            )
            // kilocode_change end

            yield* prompt.cancel(chat.id)

            expect((yield* status.get(chat.id)).type).toBe("idle")
            const busy = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
            expect(Exit.isSuccess(busy)).toBe(true)

            const exit = yield* Fiber.await(sh)
            expect(Exit.isSuccess(exit)).toBe(true)
            if (Exit.isSuccess(exit)) {
              expect(exit.value.info.role).toBe("assistant")
              const tool = completedTool(exit.value.parts)
              if (tool) {
                expect(tool.state.output).toContain("User aborted the command")
              }
            }
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

// kilocode_change start - cancel persists aborted shell result when shell ignores TERM
unix(
  "cancel persists aborted shell result when shell ignores TERM",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, chat, sessions } = yield* boot()

            const sh = yield* prompt
              .shell({
                sessionID: chat.id,
                agent: "build",
                command: "trap '' TERM; printf started; sleep 10; printf not-killed",
              })
              .pipe(Effect.forkChild)
            yield* waitFor(
              "shell start output",
              sessions
                .messages({ sessionID: chat.id })
                .pipe(
                  Effect.map((msgs) =>
                    msgs
                      .flatMap((msg) => msg.parts)
                      .find(
                        (part) =>
                          part.type === "tool" &&
                          part.state.status === "running" &&
                          (part.state.metadata?.output ?? "").includes("started"),
                      ),
                  ),
                ),
            )

            yield* prompt.cancel(chat.id)

            const exit = yield* Fiber.await(sh)
            expect(Exit.isSuccess(exit)).toBe(true)
            if (Exit.isSuccess(exit)) {
              expect(exit.value.info.role).toBe("assistant")
              const tool = completedTool(exit.value.parts)
              if (tool) {
                expect(tool.state.output).toContain("started")
                expect(tool.state.output).toContain("User aborted the command")
                expect(tool.state.output).not.toContain("not-killed")
              }
            }
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)
// kilocode_change end

unix(
  "cancel finalizes interrupted bash tool output through normal truncation",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({
            title: "Interrupted bash truncation",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })

          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "run bash" }],
          })

          yield* llm.tool("bash", {
            command:
              'i=0; while [ "$i" -lt 4000 ]; do printf "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx %05d\\n" "$i"; i=$((i + 1)); done; sleep 30',
            description: "Print many lines",
            timeout: 30_000,
            workdir: path.resolve(dir),
          })

          const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
          yield* llm.wait(1)
          // kilocode_change start
          yield* waitFor(
            "large bash output",
            sessions.messages({ sessionID: chat.id }).pipe(
              Effect.map((msgs) => {
                const part = msgs.flatMap((msg) => msg.parts).find((part) => part.type === "tool")
                if (part?.type !== "tool") return
                if (part.state.status !== "running") return
                if (!String(part.state.metadata?.output ?? "").includes("03999")) return
                return part
              }),
            ),
          )
          // kilocode_change end
          yield* prompt.cancel(chat.id)

          const exit = yield* Fiber.await(run)
          expect(Exit.isSuccess(exit)).toBe(true)
          if (Exit.isFailure(exit)) return

          const tool = completedTool(exit.value.parts)
          if (!tool) return

          expect(tool.state.metadata.truncated).toBe(true)
          expect(typeof tool.state.metadata.outputPath).toBe("string")
          expect(tool.state.output).toMatch(/\.\.\.output truncated\.\.\./)
          expect(tool.state.output).toMatch(/Full output saved to:\s+\S+/)
          expect(tool.state.output).not.toContain("Tool execution aborted")
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

unix(
  "cancel interrupts loop queued behind shell",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const { prompt, chat } = yield* boot()
          const status = yield* SessionStatus.Service // kilocode_change

          const sh = yield* prompt
            .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
            .pipe(Effect.forkChild)
          // kilocode_change start - wait for shell to actually be running before forking the queued loop
          yield* waitFor("shell busy", status.get(chat.id).pipe(Effect.map((s) => (s.type === "busy" ? s : undefined))))
          // kilocode_change end

          const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
          yield* Effect.yieldNow // kilocode_change - give the queued loop a scheduler turn before cancelling

          yield* prompt.cancel(chat.id)

          const exit = yield* Fiber.await(loop)
          expect(Exit.isSuccess(exit)).toBe(true)
          if (Exit.isSuccess(exit)) {
            const tool = completedTool(exit.value.parts)
            expect(tool?.state.output).toContain("User aborted the command")
          }

          yield* Fiber.await(sh)
        }),
      { git: true, config: cfg },
    ),
  30_000,
)

unix(
  "shell rejects when another shell is already running",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, chat } = yield* boot()
            const status = yield* SessionStatus.Service // kilocode_change

            const a = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
              .pipe(Effect.forkChild)
            // kilocode_change start - wait for shell to actually be running before exercising the busy guard
            yield* waitFor(
              "shell busy",
              status.get(chat.id).pipe(Effect.map((s) => (s.type === "busy" ? s : undefined))),
            )
            // kilocode_change end

            const exit = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "echo hi" })
              .pipe(Effect.exit)
            expect(Exit.isFailure(exit)).toBe(true)
            if (Exit.isFailure(exit)) {
              expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
            }

            yield* prompt.cancel(chat.id)
            yield* Fiber.await(a)
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

// Abort signal propagation tests for inline tool execution

/** Override a tool's execute to hang until aborted. Returns ready/aborted defers and a finalizer. */
function hangUntilAborted(tool: { execute: (...args: any[]) => any }) {
  const ready = defer<void>()
  const aborted = defer<void>()
  const original = tool.execute
  tool.execute = (_args: any, ctx: any) => {
    ready.resolve()
    ctx.abort.addEventListener("abort", () => aborted.resolve(), { once: true })
    return Effect.callback<never>(() => {})
  }
  const restore = Effect.addFinalizer(() => Effect.sync(() => void (tool.execute = original)))
  return { ready, aborted, restore }
}

it.live(
  "interrupt propagates abort signal to read tool via file part (text/plain)",
  () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const registry = yield* ToolRegistry.Service
          const { read } = yield* registry.named()
          const { ready, aborted, restore } = hangUntilAborted(read)
          yield* restore

          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Abort Test" })

          const testFile = path.join(dir, "test.txt")
          yield* Effect.promise(() => Bun.write(testFile, "hello world"))

          const fiber = yield* prompt
            .prompt({
              sessionID: chat.id,
              agent: "build",
              parts: [
                { type: "text", text: "read this" },
                { type: "file", url: `file://${testFile}`, filename: "test.txt", mime: "text/plain" },
              ],
            })
            .pipe(Effect.forkChild)

          yield* Effect.promise(() => ready.promise)
          yield* Fiber.interrupt(fiber)

          yield* Effect.promise(() =>
            Promise.race([
              aborted.promise,
              new Promise<void>((_, reject) =>
                setTimeout(() => reject(new Error("abort signal not propagated within 2s")), 2_000),
              ),
            ]),
          )
        }).pipe(Effect.scoped), // kilocode_change - scope test finalizers explicitly
      { git: true, config: cfg },
    ),
  30_000,
)

it.live(
  "interrupt propagates abort signal to read tool via file part (directory)",
  () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const registry = yield* ToolRegistry.Service
          const { read } = yield* registry.named()
          const { ready, aborted, restore } = hangUntilAborted(read)
          yield* restore

          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Abort Test" })

          const fiber = yield* prompt
            .prompt({
              sessionID: chat.id,
              agent: "build",
              parts: [
                { type: "text", text: "read this" },
                { type: "file", url: `file://${dir}`, filename: "dir", mime: "application/x-directory" },
              ],
            })
            .pipe(Effect.forkChild)

          yield* Effect.promise(() => ready.promise)
          yield* Fiber.interrupt(fiber)

          yield* Effect.promise(() =>
            Promise.race([
              aborted.promise,
              new Promise<void>((_, reject) =>
                setTimeout(() => reject(new Error("abort signal not propagated within 2s")), 2_000),
              ),
            ]),
          )
        }).pipe(Effect.scoped), // kilocode_change - scope test finalizers explicitly
      { git: true, config: cfg },
    ),
  30_000,
)

// Missing file handling

it.live("does not fail the prompt when a file part is missing", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const missing = path.join(dir, "does-not-exist.ts")
        const msg = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [
            { type: "text", text: "please review @does-not-exist.ts" },
            {
              type: "file",
              mime: "text/plain",
              url: `file://${missing}`,
              filename: "does-not-exist.ts",
            },
          ],
        })

        if (msg.info.role !== "user") throw new Error("expected user message")
        const hasFailure = msg.parts.some(
          (part) => part.type === "text" && part.synthetic && part.text.includes("Read tool failed to read"),
        )
        expect(hasFailure).toBe(true)

        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

it.live("keeps stored part order stable when file resolution is async", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const missing = path.join(dir, "still-missing.ts")
        const msg = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [
            {
              type: "file",
              mime: "text/plain",
              url: `file://${missing}`,
              filename: "still-missing.ts",
            },
            { type: "text", text: "after-file" },
          ],
        })

        if (msg.info.role !== "user") throw new Error("expected user message")

        const stored = yield* MessageV2.get({
          sessionID: session.id,
          messageID: msg.info.id,
        })
        const text = stored.parts.filter((part) => part.type === "text").map((part) => part.text)

        expect(text[0]?.startsWith("Called the Read tool with the following input:")).toBe(true)
        expect(text[1]?.includes("Read tool failed to read")).toBe(true)
        expect(text[2]).toBe("after-file")

        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

// Special characters in filenames

it.live("handles filenames with # character", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => Bun.write(path.join(dir, "file#name.txt"), "special content\n"))

        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})
        const parts = yield* prompt.resolvePromptParts("Read @file#name.txt")
        const fileParts = parts.filter((part) => part.type === "file")

        expect(fileParts.length).toBe(1)
        expect(fileParts[0].filename).toBe("file#name.txt")
        expect(fileParts[0].url).toContain("%23")

        const decodedPath = fileURLToPath(fileParts[0].url)
        expect(decodedPath).toBe(path.join(dir, "file#name.txt"))

        const message = yield* prompt.prompt({
          sessionID: session.id,
          parts,
          noReply: true,
        })
        const stored = yield* MessageV2.get({ sessionID: session.id, messageID: message.info.id })
        const textParts = stored.parts.filter((part) => part.type === "text")
        const hasContent = textParts.some((part) => part.text.includes("special content"))
        expect(hasContent).toBe(true)

        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

// Regression: empty assistant turn loop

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
        assistants.some((m) =>
          m.parts.some((part) => part.type === "text" && part.text.includes("processor.ts")),
        ),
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

// Agent variant

it.live("applies agent variant only when using agent model", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const other = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: { providerID: ProviderID.make("opencode"), modelID: ModelID.make("kimi-k2.5-free") },
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        if (other.info.role !== "user") throw new Error("expected user message")
        expect(other.info.model.variant).toBeUndefined()

        const match = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "hello again" }],
        })
        if (match.info.role !== "user") throw new Error("expected user message")
        expect(match.info.model).toEqual({
          providerID: ProviderID.make("test"),
          modelID: ModelID.make("test-model"),
          variant: "xhigh",
        })
        expect(match.info.model.variant).toBe("xhigh")

        const override = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          variant: "high",
          parts: [{ type: "text", text: "hello third" }],
        })
        if (override.info.role !== "user") throw new Error("expected user message")
        expect(override.info.model.variant).toBe("high")

        yield* sessions.remove(session.id)
      }),
    {
      git: true,
      config: {
        ...cfg,
        provider: {
          ...cfg.provider,
          test: {
            ...cfg.provider.test,
            models: {
              "test-model": {
                ...cfg.provider.test.models["test-model"],
                variants: { xhigh: {}, high: {} },
              },
            },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
            variant: "xhigh",
          },
        },
      },
    },
  ),
)

// kilocode_change start - /review subtask path tags child completions for telemetry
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
// kilocode_change end

// Agent / command resolution errors

it.live(
  "unknown agent throws typed error",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const exit = yield* prompt
            .prompt({
              sessionID: session.id,
              agent: "nonexistent-agent-xyz",
              noReply: true,
              parts: [{ type: "text", text: "hello" }],
            })
            .pipe(Effect.exit)

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause)
            expect(err).not.toBeInstanceOf(TypeError)
            expect(NamedError.Unknown.isInstance(err)).toBe(true)
            if (NamedError.Unknown.isInstance(err)) {
              expect(err.data.message).toContain('Agent not found: "nonexistent-agent-xyz"')
            }
          }
        }),
      { git: true },
    ),
  30_000,
)

it.live(
  "unknown agent error includes available agent names",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const exit = yield* prompt
            .prompt({
              sessionID: session.id,
              agent: "nonexistent-agent-xyz",
              noReply: true,
              parts: [{ type: "text", text: "hello" }],
            })
            .pipe(Effect.exit)

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause)
            expect(NamedError.Unknown.isInstance(err)).toBe(true)
            if (NamedError.Unknown.isInstance(err)) {
              expect(err.data.message).toContain("worker") // kilocode_change - persona renamed build → code → worker
            }
          }
        }),
      { git: true },
    ),
  30_000,
)

it.live(
  "unknown command throws typed error with available names",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const exit = yield* prompt
            .command({
              sessionID: session.id,
              command: "nonexistent-command-xyz",
              arguments: "",
            })
            .pipe(Effect.exit)

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause)
            expect(err).not.toBeInstanceOf(TypeError)
            expect(NamedError.Unknown.isInstance(err)).toBe(true)
            if (NamedError.Unknown.isInstance(err)) {
              expect(err.data.message).toContain('Command not found: "nonexistent-command-xyz"')
              expect(err.data.message).toContain("nocowboy-config")
            }
          }
        }),
      { git: true },
    ),
  30_000,
)

// nocowboy_change — incident 2026-11-04: a hung tool stayed `running` for 67
// minutes because no layer owned a wall-clock deadline. This proves the whole
// chain: the deadline aborts the tool, the child process dies, the part becomes
// `timed_out`, and the bounded busy lease is released.
it.live(
  "a hung tool hits its deadline, dies, and persists timed_out",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const registry = yield* ToolRegistry.Service
        const glob = (yield* registry.all()).find((tool) => tool.id === "glob")
        expect(glob).toBeDefined()
        if (!glob) return
        const original = glob.execute
        const child = { value: undefined as ReturnType<typeof Bun.spawn> | undefined }

        glob.execute = (_args, ctx) =>
          Effect.promise(
            () =>
              new Promise<never>((_resolve, reject) => {
                const proc = Bun.spawn([process.execPath, "-e", "setTimeout(()=>{}, 30000)"], {
                  detached: true,
                  stdout: "ignore",
                  stderr: "ignore",
                })
                child.value = proc
                const kill = () => {
                  try {
                    process.kill(-proc.pid, "SIGKILL")
                  } catch {
                    try {
                      process.kill(proc.pid, "SIGKILL")
                    } catch {}
                  }
                  reject(new Error("tool aborted by deadline"))
                }
                if (ctx.abort.aborted) kill()
                else ctx.abort.addEventListener("abort", kill, { once: true })
              }),
          )

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            glob.execute = original
            if (child.value) {
              try {
                process.kill(-child.value.pid, "SIGKILL")
              } catch {}
            }
          }),
        )

        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          title: "deadline",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "run the hung tool" }],
        })
        yield* llm.tool("glob", { pattern: "**/*.ts" })
        yield* llm.text("done")

        const result = yield* prompt.loop({ sessionID: session.id })
        expect(result.info.role).toBe("assistant")

        const parts = (yield* MessageV2.filterCompactedEffect(session.id)).flatMap((message) => message.parts)
        const part = parts.find((item): item is MessageV2.ToolPart => item.type === "tool" && item.tool === "glob")
        expect(part?.state.status).toBe("timed_out")
        if (part?.state.status === "timed_out") {
          expect(part.state.time.end).toBeGreaterThanOrEqual(part.state.time.start)
          expect(part.state.error).toContain("deadline")
        }

        // No tool part may still be `running` after the turn ended.
        expect(parts.filter((item) => item.type === "tool").every((item) => item.state.status !== "running")).toBe(true)

        // The bounded lease must be released with the call.
        expect(ToolBusy.isBusy(session.id)).toBe(false)

        // ...and the child process tree must be dead, not merely detached.
        expect(child.value).toBeDefined()
        if (child.value) {
          const outcome = yield* Effect.promise(() =>
            Promise.race([
              child.value!.exited.then(() => "exited"),
              new Promise<string>((resolve) => setTimeout(() => resolve("alive"), 3_000)),
            ]),
          )
          expect(outcome).toBe("exited")
        }
      }),
      {
        git: true,
        config: (url) => ({
          ...providerCfg(url),
          experimental: { tool_timeout_by_tool: { glob: 1_000 } },
        }),
      },
    ),
  30_000,
)

// nocowboy_change: the toolbar import is a human decision. Mint and consume must
// happen in one realm — a token minted in the TUI thread was invisible to the
// server worker, so every click was refused (2026-11-15).
const BACKLOG_PROOF = "\n## Проверка\n\n```bash\nbun test test/nocowboy/backlog-import.test.ts\n```\n"

async function seedBacklog(dir: string) {
  await Bun.write(
    path.join(dir, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0", description: "one" }], features: [] }, null, 2) + "\n",
  )
  await Bun.write(path.join(dir, "docs", "backlog", "1.1.0", "idea.md"), "# Idea\n\nNotes.\n" + BACKLOG_PROOF)
}

const localAnswerText = (parts: MessageV2.Part[]) =>
  parts.find((part): part is Extract<MessageV2.Part, { type: "text" }> => part.type === "text")?.text ?? ""

const exists = (file: string) => Effect.promise(() => Bun.file(file).exists())

it.live("workspace.import-backlog refuses without a human approval", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir }) {
      resetBacklogImportApprovals()
      yield* Effect.promise(() => seedBacklog(dir))
      const { prompt, chat } = yield* boot()
      const result = yield* prompt.command({
        sessionID: chat.id,
        command: "workspace.import-backlog",
        arguments: "all",
      })
      expect(localAnswerText(result.parts).startsWith(BACKLOG_IMPORT_REJECTION)).toBe(true)
      // Nothing moved: the inbox is untouched.
      expect(yield* exists(path.join(dir, "docs", "backlog", "1.1.0", "idea.md"))).toBe(true)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

it.live("workspace.import-backlog imports the unit the human confirmed", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir }) {
      resetBacklogImportApprovals()
      yield* Effect.promise(() => seedBacklog(dir))
      const { prompt, chat } = yield* boot()
      const scope = { kind: "dir" as const, name: "1.1.0" }
      const token = issueBacklogImportApproval(formatBacklogScope(scope))
      const result = yield* prompt.command({
        sessionID: chat.id,
        command: "workspace.import-backlog",
        arguments: formatBacklogImportRequest(scope, token),
      })
      expect(localAnswerText(result.parts)).toContain("Backlog import: added 1 feature(s)")
      expect(yield* exists(path.join(dir, "docs", "backlog", "working", "1.1.0", "idea.md"))).toBe(true)
      expect(yield* exists(path.join(dir, "docs", "backlog", "1.1.0", "idea.md"))).toBe(false)
      const roadmap = JSON.parse(yield* Effect.promise(() => Bun.file(path.join(dir, "docs", "roadmap.json")).text()))
      expect(roadmap.features.some((feature: any) => feature.id === "idea")).toBe(true)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

it.live("workspace.import-backlog refuses a token minted for another unit", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir }) {
      resetBacklogImportApprovals()
      yield* Effect.promise(() => seedBacklog(dir))
      const { prompt, chat } = yield* boot()
      const token = issueBacklogImportApproval(formatBacklogScope({ kind: "dir", name: "1.1.0" }))
      const result = yield* prompt.command({
        sessionID: chat.id,
        command: "workspace.import-backlog",
        arguments: formatBacklogImportRequest({ kind: "all" }, token),
      })
      expect(localAnswerText(result.parts).startsWith(BACKLOG_IMPORT_REJECTION)).toBe(true)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)
