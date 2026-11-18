import {
  Bus,
  Effect,
  Log,
  MessageV2,
  Session,
  SessionPrompt,
  TuiEvent,
  assistantDirectiveLines,
  capturedRequest,
  expect,
  it,
  mock,
  provideTmpdirServer,
  providerCfg,
  reply,
  spyOn,
  user,
} from "./prompt-support"

it.live(
  "prompt runs a hub cascade in the same session, without subagent sessions",
  () =>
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
          msgs.filter((m) => m.info.role === "assistant").map((m) => (m.info.role === "assistant" ? m.info.agent : "")),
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
it.live(
  "a turn that switches agents names the role that runs now",
  () =>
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
it.live(
  "a role-to-role directive is redirected to the hub as a proposal",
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
        expect(lines.some((line) => line.includes("handoff accepted") && line.includes('"target":"reviewer"'))).toBe(
          true,
        )
        expect(lines.some((line) => line.includes("redirected to the hub"))).toBe(false)
      }),
      { git: true, config: providerCfg },
    ),
  40_000,
)
