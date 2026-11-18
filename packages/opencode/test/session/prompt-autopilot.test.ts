import {
  Bus,
  Effect,
  GoalService,
  MessageV2,
  Session,
  SessionPrompt,
  boot,
  expect,
  it,
  mock,
  path,
  pollWithTimeout,
  provideTmpdirServer,
  providerCfg,
  user,
} from "./prompt-support"

it.live(
  "autopilot goal continues across turns without a user message",
  () =>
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
        const realUser = userMsgs.filter((m) => !m.parts.some((p) => p.type === "text" && p.synthetic === true))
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
it.live(
  "roadmap preflight states the pool width of a parallel run",
  () =>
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
it.live(
  "autopilot publishes live goal state on the bus",
  () =>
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
