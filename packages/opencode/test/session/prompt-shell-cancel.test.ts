import {
  Effect,
  Exit,
  Fiber,
  SessionStatus,
  boot,
  cfg,
  completedTool,
  expect,
  provideTmpdirInstance,
  provideTmpdirServer,
  providerCfg,
  unix,
  waitFor,
  withSh,
} from "./prompt-support"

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
