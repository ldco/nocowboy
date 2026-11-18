import {
  Cause,
  Effect,
  Exit,
  Fiber,
  Question,
  Session,
  SessionPrompt,
  expect,
  it,
  path,
  pathToFileURL,
  provideTmpdirServer,
  providerCfg,
  user,
  waitFor,
} from "./prompt-support"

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
