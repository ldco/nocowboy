import {
  Effect,
  MessageV2,
  Session,
  SessionPrompt,
  ToolBusy,
  ToolRegistry,
  expect,
  it,
  provideTmpdirServer,
  providerCfg,
} from "./prompt-support"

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
