import { afterEach, beforeEach, describe, expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Command } from "../../../src/command"
import { Question } from "../../../src/question"
import { SuggestTool } from "../../../src/nocowboy/suggestion/tool"
import { NoCowboySession } from "../../../src/nocowboy/session"
import { GoalService } from "../../../src/nocowboy/session/goal"
import { Tool } from "../../../src/tool/tool"
import { Truncate } from "../../../src/tool/truncate"
import { Agent } from "../../../src/agent/agent"
import { SessionStatus } from "../../../src/session/status"
import { testEffect } from "../../lib/effect"

const cmds: Record<string, Command.Info> = {}
const names: string[] = []
const command = Layer.succeed(
  Command.Service,
  Command.Service.of({
    get: (name) =>
      Effect.sync(() => {
        names.push(name)
        return cmds[name]
      }),
    list: () => Effect.succeed(Object.values(cmds)),
  }),
)
const statuses: Array<[string, SessionStatus.Info]> = []
const status = Layer.succeed(
  SessionStatus.Service,
  SessionStatus.Service.of({
    get: () => Effect.succeed({ type: "idle" }),
    list: () => Effect.succeed(new Map()),
    set: (sessionID, value) => Effect.sync(() => statuses.push([sessionID, value])),
  }),
)

const asked: Array<Parameters<Question.Interface["ask"]>[0]> = []
let answer: (
  input: Parameters<Question.Interface["ask"]>[0],
) => Effect.Effect<ReadonlyArray<Question.Answer>, Question.RejectedError> = () =>
  Effect.die("unexpected question.ask")
const question = Layer.succeed(
  Question.Service,
  Question.Service.of({
    ask: (input) => {
      asked.push(input)
      return answer(input)
    },
    reply: () => Effect.void,
    reject: () => Effect.void,
    list: () => Effect.succeed([]),
    dismissAll: () => Effect.void,
  }),
)

const it = testEffect(Layer.mergeAll(Truncate.defaultLayer, Agent.defaultLayer, command, status, question))

const init = Effect.fn("SuggestToolTest.init")(function* () {
  const info = yield* SuggestTool
  return yield* Tool.init(info)
})

const ctx = {
  sessionID: "ses_test",
  messageID: "msg_assistant",
  callID: "call_suggest",
  agent: "code",
  abort: AbortSignal.any([]),
  messages: [
    {
      info: {
        id: "msg_user",
        role: "user",
        sessionID: "ses_test",
        time: { created: 1 },
        agent: "code",
        model: { providerID: "openai", modelID: "gpt-4" },
      },
      parts: [],
    },
  ],
  metadata: () => {},
  ask: () => Effect.void,
}

describe("tool.suggest", () => {
  beforeEach(() => {
    asked.length = 0
    names.length = 0
    statuses.length = 0
    for (const name of Object.keys(cmds)) delete cmds[name]
    answer = () => Effect.die("unexpected question.ask")
  })

  afterEach(() => {
    // no shared spies to restore
  })

  it.live("renders through the shared footer question picker", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Start review"]])

      yield* tool.execute(
        {
          suggest: "Run review?",
          actions: [{ label: "Start review", description: "Run a local review now", prompt: "/local-review-uncommitted" }],
        },
        ctx as any,
      )

      expect(asked).toHaveLength(1)
      expect(asked[0]).toMatchObject({
        sessionID: ctx.sessionID,
        blocking: true,
        tool: { messageID: ctx.messageID, callID: ctx.callID },
        questions: [
          {
            question: "Run review?",
            header: "Next step",
            custom: true,
            options: [{ label: "Start review", description: "Run a local review now" }],
          },
        ],
      })
    }),
  )

  it.live("forwards an action mode to the picker option", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Implement"]])

      yield* tool.execute(
        {
          suggest: "What next?",
          actions: [{ label: "Implement", prompt: "implement it", mode: "worker" }],
        },
        ctx as any,
      )

      expect((asked[0]?.questions[0] as any).options[0]).toEqual({
        label: "Implement",
        description: "",
        mode: "worker",
      })
    }),
  )

  it.live("returns dismissal result when the picker is dismissed", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.fail(new Question.RejectedError())

      const result = yield* tool.execute(
        {
          suggest: "Run review?",
          actions: [{ label: "Start", prompt: "/local-review-uncommitted" }],
        },
        ctx as any,
      )

      expect(result.title).toBe("Suggestion dismissed")
      expect(result.output).toBe("User dismissed the suggestion.")
      expect(result.metadata.dismissed).toBe(true)
      expect(result.metadata.accepted).toBeUndefined()
    }),
  )

  it.live("resolves command template for slash-command action prompt", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Start review"]])
      cmds["local-review-uncommitted"] = {
        name: "local-review-uncommitted",
        description: "local review (uncommitted changes)",
        template: Promise.resolve("Review these uncommitted changes:\n\n## Files Changed\n..."),
        hints: [],
      }

      const result = yield* tool.execute(
        {
          suggest: "Run review?",
          actions: [{ label: "Start review", prompt: "/local-review-uncommitted" }],
        },
        ctx as any,
      )

      expect(result.title).toBe("User accepted: Start review")
      expect(result.output).toContain("Review these uncommitted changes:")
      expect(result.output).toContain("Carry out the following request now")
      expect(result.metadata.dismissed).toBe(false)
      expect(result.metadata.accepted).toEqual({
        label: "Start review",
        prompt: "/local-review-uncommitted",
      })
      expect(names).toEqual(["local-review-uncommitted"])
    }),
  )

  it.live("returns plain-text prompt directly for non-command actions", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Run tests"]])

      const result = yield* tool.execute(
        {
          suggest: "Tests might need running",
          actions: [{ label: "Run tests", prompt: "Run the test suite and fix any failures" }],
        },
        ctx as any,
      )

      expect(result.title).toBe("User accepted: Run tests")
      expect(result.output).toContain("Run the test suite and fix any failures")
      expect(result.output).toContain("Carry out the following request now")
      expect(result.metadata.dismissed).toBe(false)
      expect(names).toEqual([])
    }),
  )

  it.live("falls back to raw prompt when command is not found", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Unknown cmd"]])

      const result = yield* tool.execute(
        {
          suggest: "Try this?",
          actions: [{ label: "Unknown cmd", prompt: "/nonexistent-command" }],
        },
        ctx as any,
      )

      expect(result.title).toBe("User accepted: Unknown cmd")
      expect(result.output).toContain("/nonexistent-command")
      expect(result.metadata.dismissed).toBe(false)
    }),
  )

  it.live("falls back to raw prompt when template resolution fails", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Start review"]])
      cmds["local-review-uncommitted"] = {
        name: "local-review-uncommitted",
        description: "local review (uncommitted changes)",
        template: Promise.reject(new Error("git not found")),
        hints: [],
      }

      const result = yield* tool.execute(
        {
          suggest: "Run review?",
          actions: [{ label: "Start review", prompt: "/local-review-uncommitted" }],
        },
        ctx as any,
      )

      expect(result.title).toBe("User accepted: Start review")
      expect(result.output).toContain("/local-review-uncommitted")
      expect(result.metadata.dismissed).toBe(false)
    }),
  )

  // The free-text field is always present: a typed answer that matches no
  // action label is the human's own request, passed through verbatim.
  it.live("treats a typed answer as a free-text prompt", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Do the other thing instead"]])

      const result = yield* tool.execute(
        {
          suggest: "Pick a direction",
          actions: [{ label: "Go", prompt: "go" }],
        },
        ctx as any,
      )

      expect(result.title).toBe("User answered: Do the other thing instead")
      expect(result.output).toBe("User answered: Do the other thing instead")
      expect(result.metadata.dismissed).toBe(false)
      expect(result.metadata.accepted).toEqual({
        label: "Do the other thing instead",
        prompt: "Do the other thing instead",
      })
    }),
  )

  // Regression for https://github.com/Kilo-Org/kilocode/pull/9199: while the
  // suggest tool is blocked on user input the session status must be flipped
  // to idle so a session left with an open picker does not appear stuck busy.
  it.live("marks session idle while waiting for user response", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      const deferred = yield* Deferred.make<ReadonlyArray<Question.Answer>, Question.RejectedError>()
      answer = () => Deferred.await(deferred)

      const pending = yield* tool
        .execute(
          {
            suggest: "Run review?",
            actions: [{ label: "Start", prompt: "do it" }],
          },
          ctx as any,
        )
        .pipe(Effect.forkScoped)

      yield* Effect.sleep("10 millis")

      expect(statuses).toContainEqual([ctx.sessionID, { type: "idle" }])
      expect(statuses).not.toContainEqual([ctx.sessionID, { type: "busy" }])

      yield* Deferred.succeed(deferred, [["Start"]])
      yield* Fiber.join(pending)
    }),
  )

  // Regression for https://github.com/Kilo-Org/kilocode/pull/9199: once the
  // user accepts an action the session must be flipped back to busy
  // immediately so there is no idle flash while the follow-up response is
  // generated.
  it.live("restores busy status after accept, in order (idle then busy)", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.succeed([["Go"]])

      yield* tool.execute(
        {
          suggest: "Go?",
          actions: [{ label: "Go", prompt: "go" }],
        },
        ctx as any,
      )

      expect(statuses.map(([, value]) => value.type)).toEqual(["idle", "busy"])
    }),
  )

  // A dismissed suggestion leaves the session idle - the runLoop will restore
  // busy on the next iteration, so the tool must not flip busy itself when the
  // user walked away.
  it.live("leaves session idle when suggestion is dismissed", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      answer = () => Effect.fail(new Question.RejectedError())

      yield* tool.execute(
        {
          suggest: "Go?",
          actions: [{ label: "Go", prompt: "go" }],
        },
        ctx as any,
      )

      expect(statuses.map(([, value]) => value.type)).toEqual(["idle"])
    }),
  )

  // A suggestion asks a HUMAN to choose. In a subagent session nobody can
  // answer, so blocking parks the tool (and the parent agent waiting on the
  // task result) forever. The tool must short-circuit instead.
  it.live("does not block in a subagent session", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      NoCowboySession.register({ id: "ses_child", parentID: "ses_parent" })
      try {
        const result = yield* tool.execute(
          {
            suggest: "Review uncommitted changes?",
            actions: [{ label: "Review", prompt: "/local-review-uncommitted" }],
          },
          { ...ctx, sessionID: "ses_child" } as any,
        )

        expect(asked).toHaveLength(0)
        expect(result.title).toBe("Suggestion skipped (no human available)")
        expect(result.output).toContain("subagent")
        expect(result.metadata.dismissed).toBe(true)
      } finally {
        NoCowboySession.clearPlatformOverride("ses_child")
      }
    }),
  )

  // An autopilot/roadmap run keeps continuing with no user watching: a
  // suggestion there freezes the whole pipeline until someone picks an option.
  it.live("does not block in an autonomous (autopilot) session", () =>
    Effect.gen(function* () {
      const tool = yield* init()
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-goals-"))
      process.env.NOCOWBOY_GOALS_DIR = dir
      try {
        GoalService.set("ses_auto", "finish the roadmap", 100, true)
        const result = yield* tool.execute(
          {
            suggest: "Suggesting next step...",
            actions: [{ label: "Go", prompt: "go" }],
          },
          { ...ctx, sessionID: "ses_auto" } as any,
        )

        expect(asked).toHaveLength(0)
        expect(result.title).toBe("Suggestion skipped (no human available)")
        expect(result.output).toContain("autonomously")
        expect(result.metadata.dismissed).toBe(true)
      } finally {
        delete process.env.NOCOWBOY_GOALS_DIR
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }),
  )
})
