import {
  Effect,
  Fiber,
  Log,
  MessageV2,
  Session,
  SessionPrompt,
  capturedRequest,
  defer,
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
  "a user prompt queued while a routed hop runs does not preempt the hop",
  () =>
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
it.live(
  "a routed turn delivers its assignment once and then continues from the tool result",
  () =>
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
