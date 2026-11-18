import {
  Bus,
  Effect,
  GoalService,
  MessageV2,
  Session,
  SessionPrompt,
  exists,
  expect,
  it,
  path,
  pollWithTimeout,
  provideTmpdirServer,
  providerCfg,
  reply,
} from "./prompt-support"

it.live(
  "autopilot goal event carries the roadmap stage and progress",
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
            p.goal?.items?.some(
              (item: { id: string; status: string }) => item.id === "stage-one" && item.status === "in_progress",
            ),
          ),
        ).toBe(true)
        expect(forSession.every((p) => !p.goal?.items?.some((item: { id: string }) => item.id === "done-one"))).toBe(
          true,
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// nocowboy_change: the goal budget (--max-turns) is the real autopilot budget —
// a run must go past the per-turn default cap (AUTO_CONTINUE_MAX = 8) when the
// goal allows it, otherwise "run the roadmap to the end" would truncate.
it.live(
  "autopilot honours a goal budget larger than the per-turn default",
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
