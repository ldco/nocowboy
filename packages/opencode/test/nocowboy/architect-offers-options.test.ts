// kilocode_change - new file
import { beforeEach, describe, expect } from "bun:test"
import { Effect, Layer, Result, Schema } from "effect"
import { Agent } from "../../src/agent/agent"
import { Permission } from "../../src/permission"
import { Command } from "../../src/command"
import { Question } from "../../src/question"
import { SuggestTool } from "../../src/nocowboy/suggestion/tool"
import { SessionStatus } from "../../src/session/status"
import { Tool } from "../../src/tool/tool"
import { Truncate } from "../../src/tool/truncate"
import { testEffect } from "../lib/effect"

const command = Layer.succeed(
  Command.Service,
  Command.Service.of({
    get: () => Effect.succeed(undefined),
    list: () => Effect.succeed([]),
  }),
)
const status = Layer.succeed(
  SessionStatus.Service,
  SessionStatus.Service.of({
    get: () => Effect.succeed({ type: "idle" }),
    list: () => Effect.succeed(new Map()),
    set: () => Effect.void,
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

const edit = (agent: Agent.Info, pattern: string) => Permission.evaluate("edit", pattern, agent.permission).action

const ctx = {
  sessionID: "ses_architect",
  messageID: "msg_assistant",
  callID: "call_suggest",
  agent: "architect",
  abort: AbortSignal.any([]),
  messages: [
    {
      info: {
        id: "msg_user",
        role: "user",
        sessionID: "ses_architect",
        time: { created: 1 },
        agent: "architect",
        model: { providerID: "deepseek", modelID: "deepseek-v4-pro" },
      },
      parts: [],
    },
  ],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const threeActions = [
  {
    label: "Record a ticket",
    description: "Write the decision into the backlog",
    prompt: "Record a backlog ticket for the decision we just made in docs/backlog.",
  },
  {
    label: "Write an ADR",
    description: "Document the decision as an ADR",
    prompt: "Write an ADR in docs/adr for the decision we just made.",
  },
  {
    label: "Route to worker",
    description: "Hand the implementation to the worker",
    prompt: "Implement the decision we just made.",
  },
]

describe("architect offers options", () => {
  beforeEach(() => {
    asked.length = 0
    answer = () => Effect.die("unexpected question.ask")
  })

  // AC1 + AC4: the prompt loaded into the real architect agent (not a copy in
  // the test) closes a discussion with exactly three context-specific options
  // through `suggest` and forbids acting on the next step itself.
  it.instance("english prompt closes a discussion with exactly three suggest options", () =>
    Effect.gen(function* () {
      const agent = yield* (yield* Agent.Service).get("architect")
      expect(agent).toBeDefined()
      const prompt = agent!.prompt!

      expect(prompt).toContain("Close a discussion with exactly three options")
      expect(prompt).toContain("`suggest`")
      expect(prompt).toContain("exactly three")
      expect(prompt).toContain("must follow this conversation, not a template")
      // AC1: no direct action — the user chooses.
      expect(prompt).toContain("do not take that next step yourself")
      expect(prompt).toContain("Only the user's choice authorizes action")
      // AC2: the chosen backlog action has a concrete format.
      expect(prompt).toContain("docs/backlog/<name>.md")
      expect(prompt).toContain("H1 heading plus body")
      // AC3: no choice -> no write.
      expect(prompt).toContain("write **nothing** to `docs/backlog/`")
    }),
  )

  // The Russian prompt is what a `lang: "ru"` install actually loads, so the
  // same contract has to live there.
  it.instance(
    "russian prompt closes a discussion with exactly three suggest options",
    () =>
      Effect.gen(function* () {
        const agent = yield* (yield* Agent.Service).get("architect")
        const prompt = agent!.prompt!

        expect(prompt).toContain("Закрывай обсуждение ровно тремя опциями")
        expect(prompt).toContain("ровно тремя")
        expect(prompt).toContain("не делай этот шаг сам")
        expect(prompt).toContain("docs/backlog/<name>.md")
        expect(prompt).toContain("пишешь **ничего**")
      }),
    { git: true, config: { lang: "ru" } },
  )

  // AC2: the architect may write a backlog ticket once the user chose that
  // option — the path is allowed, everything outside docs design artifacts is
  // still denied.
  it.instance("architect may write docs/backlog tickets and keeps the rest denied", () =>
    Effect.gen(function* () {
      const agent = yield* (yield* Agent.Service).get("architect")
      expect(agent).toBeDefined()

      expect(edit(agent!, "docs/backlog/architect-offers-options.md")).toBe("allow")
      expect(edit(agent!, "docs/adr/007-something.md")).toBe("allow")
      expect(edit(agent!, "docs/architecture/shape.md")).toBe("allow")
      expect(edit(agent!, "src/agent/prompt/architect.txt")).toBe("deny")
      expect(edit(agent!, "docs/backlog/finished/1.8.6/old.md")).toBe("allow")
    }),
  )

  // AC4: "exactly three" must be physically reachable. The real suggest schema
  // accepts three actions and rejects a fourth; the model-facing description
  // states the three-option rule.
  it.live("suggest accepts three actions, rejects four, and says exactly three", () =>
    Effect.gen(function* () {
      const loaded = yield* Tool.init(yield* SuggestTool)

      const three = Schema.decodeUnknownResult(loaded.parameters)({ suggest: "Next step", actions: threeActions })
      expect(Result.isSuccess(three)).toBe(true)

      const four = Schema.decodeUnknownResult(loaded.parameters)({
        suggest: "Next step",
        actions: [...threeActions, { label: "Fourth", prompt: "do a fourth thing" }],
      })
      expect(Result.isSuccess(four)).toBe(false)

      expect(loaded.description).toContain("exactly three")
      expect(loaded.description).toContain("Do not act on the proposed step")
    }),
  )

  // AC1/AC4 at runtime: when the user accepts, the picker carried all three
  // options and the tool returns the accepted prompt — the architect acts only
  // then, on the chosen option.
  it.live("runtime suggestion carries all three options and acts only after a choice", () =>
    Effect.gen(function* () {
      answer = () => Effect.succeed([[threeActions[0].label]])
      const loaded = yield* Tool.init(yield* SuggestTool)

      const result = yield* loaded.execute({ suggest: "What next?", actions: threeActions } as any, ctx as any)

      expect(asked).toHaveLength(1)
      expect(asked[0]?.questions[0]?.options).toHaveLength(3)
      expect(result.metadata.dismissed).toBe(false)
      expect(result.output).toContain(threeActions[0].prompt)
      expect(result.output).toContain("Carry out the following request now")
    }),
  )

  // AC3: dismissing the picker performs nothing. The tool must not return an
  // instruction to write anything, so a non-chosen backlog ticket cannot be
  // produced by this path.
  it.live("dismissing the suggestion writes nothing and instructs nothing", () =>
    Effect.gen(function* () {
      answer = () => Effect.fail(new Question.RejectedError())
      const loaded = yield* Tool.init(yield* SuggestTool)

      const result = yield* loaded.execute({ suggest: "What next?", actions: threeActions } as any, ctx as any)

      expect(result.metadata.dismissed).toBe(true)
      expect(result.metadata.accepted).toBeUndefined()
      expect(result.output).toBe("User dismissed the suggestion.")
      expect(result.output).not.toContain("docs/backlog")
      expect(result.output).not.toContain("Carry out")
    }),
  )
})
