import {
  Bus,
  Effect,
  Log,
  RouteDirectiveFenced,
  Session,
  SessionPrompt,
  TuiEvent,
  expect,
  httpError,
  it,
  mock,
  provideTmpdirServer,
  providerCfg,
  reply,
  spyOn,
} from "./prompt-support"

it.live(
  "a directive that opens the reply inside a fence hands off and reports the recovery",
  () =>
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
        yield* llm.push(
          reply().text(fenced).stop(),
          reply().text("plan drafted").stop(),
          reply().text("closing").stop(),
        )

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

it.live(
  "a routed agent that ends without a handoff returns the turn to auto",
  () =>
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
          lines.some(
            (line) => line.includes("handoff defaulted to the next stage") && line.includes('"target":"reviewer"'),
          ),
        ).toBe(true)
        expect(
          lines.some(
            (line) => line.includes("handoff defaulted to the next stage") && line.includes('"target":"auto"'),
          ),
        ).toBe(true)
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
it.live(
  "a failed role turn does not hand the turn to the hub",
  () =>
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
