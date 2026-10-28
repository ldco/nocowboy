import { afterEach, describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Layer } from "effect"
import type { TranscriptionModelV3 } from "@ai-sdk/provider"
import { Config } from "../../src/config/config"
import { Provider } from "../../src/provider/provider"
import { ProviderTest } from "../fake/provider"
import { HttpRouter } from "effect/unstable/http"
import * as Log from "@nocowboy/core/util/log"
import { Voice, VoiceVocabulary } from "../../src/nocowboy/voice"
import * as HttpApiServer from "../../src/server/routes/instance/httpapi/server"
import { createUploadRateLimiter, UPLOAD_LIMIT } from "../../src/server/routes/instance/httpapi/handlers/voice"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"

void Log.init({ print: false })

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

function app(service: Voice.Interface, env?: Record<string, string>) {
  const routes = HttpApiServer.createRoutes(undefined, {
    speechToText: Layer.succeed(Voice.Service, Voice.Service.of(service)),
  })
  const handler = HttpRouter.toWebHandler(
    env ? routes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))) : routes,
    { disableLogger: true },
  ).handler
  return {
    request(input: string | URL | Request, init?: RequestInit) {
      return handler(input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init), HttpApiServer.context)
    },
  }
}

function defaultApp() {
  const handler = HttpRouter.toWebHandler(HttpApiServer.routes, { disableLogger: true }).handler
  return {
    request(input: string | URL | Request, init?: RequestInit) {
      return handler(input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init), HttpApiServer.context)
    },
  }
}

const WEBM = new Uint8Array([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81, 0x04,
])
const MP4 = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00,
])

function webm(marker?: string) {
  const extra = marker ? new TextEncoder().encode(marker) : new Uint8Array()
  return new Uint8Array([...WEBM, ...extra])
}

function upload(directory: string, bytes: Uint8Array, options: { name?: string; type?: string; durationMs?: number } = {}) {
  const form = new FormData()
  form.set("audio", new File([bytes.slice().buffer as ArrayBuffer], options.name ?? "voice.webm", { type: options.type ?? "audio/webm;codecs=opus" }))
  if (options.durationMs !== undefined) form.set("duration_ms", String(options.durationMs))
  return {
    method: "POST",
    headers: { "x-nocowboy-directory": encodeURIComponent(directory) },
    body: form,
  } satisfies RequestInit
}

function port(overrides: Partial<Voice.ModelPort> = {}) {
  const calls: Voice.TranscriptionRequest[] = []
  const model: Voice.ModelPort = {
    model: "test/whisper-1",
    transcribe: async (request) => {
      calls.push(request)
      return "hello from voice"
    },
    ...overrides,
  }
  return { model, calls }
}

describe("POST /voice/transcribe", () => {
  test("accepts webm/opus and returns the configured model transcript", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    await Bun.write(path.join(tmp.path, "src", "parser.ts"), "export const parsePrompt = 1\n")
    const whisper = port()
    const service = Voice.createService(() => Effect.succeed(whisper.model))

    const response = await app(service).request("/voice/transcribe", upload(tmp.path, webm(), { durationMs: 1200 }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: "hello from voice" })
    expect(whisper.calls).toHaveLength(1)
    expect(whisper.calls[0]?.mediaType).toBe("audio/webm")
    // AC5: the project vocabulary is passed as a transcription hint.
    expect(whisper.calls[0]?.hint).toContain("parser")
  })

  test("accepts mp4/aac recordings from Safari", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const whisper = port()
    const service = Voice.createService(() => Effect.succeed(whisper.model))

    const response = await app(service).request(
      "/voice/transcribe",
      upload(tmp.path, MP4, { name: "voice.m4a", type: "audio/mp4" }),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: "hello from voice" })
    expect(whisper.calls[0]?.mediaType).toBe("audio/mp4")
  })

  test("rejects empty, corrupt and oversized uploads with actionable 4xx responses", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const server = app(Voice.createService(() => Effect.succeed(port().model)))

    const empty = await server.request("/voice/transcribe", upload(tmp.path, new Uint8Array()))
    expect(empty.status).toBe(400)
    expect(((await empty.json()) as { data: { code: string; message: string } }).data).toMatchObject({
      code: "empty_audio",
    })

    const corrupt = await server.request(
      "/voice/transcribe",
      upload(tmp.path, new TextEncoder().encode("this is not audio at all")),
    )
    expect(corrupt.status).toBe(400)
    expect(((await corrupt.json()) as { data: { code: string; message: string } }).data.code).toBe("corrupt_audio")

    const unsupported = await server.request(
      "/voice/transcribe",
      upload(tmp.path, webm(), { name: "voice.txt", type: "text/plain" }),
    )
    expect(unsupported.status).toBe(400)
    expect(((await unsupported.json()) as { data: { code: string } }).data.code).toBe("unsupported_audio_type")

    const tooLong = await server.request("/voice/transcribe", upload(tmp.path, webm(), { durationMs: 999_000 }))
    expect(tooLong.status).toBe(413)
    expect(((await tooLong.json()) as { data: { code: string; message: string } }).data).toMatchObject({
      code: "audio_too_long",
    })

    const missing = await server.request("/voice/transcribe", {
      method: "POST",
      headers: { "x-nocowboy-directory": encodeURIComponent(tmp.path) },
      body: "not multipart",
    })
    expect(missing.status).toBe(400)
    expect(((await missing.json()) as { data: { code: string } }).data.code).toBe("invalid_multipart")
  })

  test("caps the audio size before it reaches the provider", () => {
    const tooLarge = Voice.validateAudio({
      audio: new Uint8Array(Voice.MAX_AUDIO_BYTES + 1),
      contentType: "audio/webm",
    })
    expect(tooLarge?.status).toBe(413)
    expect(tooLarge?.code).toBe("audio_too_large")
  })

  test("deletes the temp audio and never writes its bytes to logs or session storage", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const marker = `VOICE_SECRET_${crypto.randomUUID().replaceAll("-", "")}`
    const bytes = webm(marker)
    let seenPath = ""
    let seenAtProvider = false
    const service = Voice.createService(() =>
      Effect.succeed({
        model: "test/whisper-1",
        transcribe: async (request) => {
          seenPath = request.audioPath
          // Written outside the project, readable by the provider, gone afterwards.
          seenAtProvider = existsSync(request.audioPath) && !request.audioPath.startsWith(tmp.path)
          expect(readFileSync(request.audioPath).toString("latin1")).toContain(marker)
          return "transcribed"
        },
      }),
    )

    const response = await app(service).request("/voice/transcribe", upload(tmp.path, bytes, { durationMs: 500 }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: "transcribed" })
    expect(seenAtProvider).toBe(true)
    expect(seenPath.length).toBeGreaterThan(0)
    expect(existsSync(seenPath)).toBe(false)

    await Bun.sleep(100)
    const logfile = Log.file()
    if (existsSync(logfile)) {
      expect(readFileSync(logfile, "utf8")).not.toContain(marker)
    }
    const storage = path.join(Global.Path.data, "storage")
    if (existsSync(storage)) {
      const found = new Bun.Glob("**/*").scanSync({ cwd: storage, dot: true })
      for (const file of found) {
        const full = path.join(storage, file)
        if (!statSync(full).isFile()) continue
        expect(readFileSync(full, "utf8")).not.toContain(marker)
      }
    }
  })

  test("reports an actionable 503 when no speech model is configured", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await app(Voice.createService(() => Effect.succeed(undefined))).request(
      "/voice/transcribe",
      upload(tmp.path, webm()),
    )
    expect(response.status).toBe(503)
    const body = (await response.json()) as { data: { code: string; message: string } }
    expect(body.data.code).toBe("voice_not_configured")
    expect(body.data.message).toContain("speech_to_text_model")
  })

  test("the default layer reads experimental.speech_to_text_model and calls the AI SDK model", async () => {
    const calls: Array<Parameters<TranscriptionModelV3["doGenerate"]>[0]> = []
    const transcription = {
      specificationVersion: "v3",
      provider: "test",
      modelId: "whisper-1",
      doGenerate: async (options: Parameters<TranscriptionModelV3["doGenerate"]>[0]) => {
        calls.push(options)
        return {
          text: "model transcript",
          segments: [],
          language: "en",
          durationInSeconds: 1,
          warnings: [],
          response: { timestamp: new Date(), modelId: "whisper-1" },
        }
      },
    } as TranscriptionModelV3
    const model = ProviderTest.model({ id: "whisper-1" as never, providerID: "test" as never })
    const provider = ProviderTest.fake({
      model,
      getTranscription: Effect.fn("TestProvider.getTranscription")(() => Effect.succeed(transcription)),
    })
    const info = { experimental: { speech_to_text_model: "test/whisper-1" } } as Config.Info
    const config = Config.Service.of({
      get: () => Effect.succeed(info),
      getGlobal: () => Effect.succeed(info),
      getConsoleState: () => Effect.die("unused"),
      update: () => Effect.void,
      updateGlobal: () => Effect.succeed({ info, changed: false }),
      invalidate: () => Effect.void,
      directories: () => Effect.succeed([]),
      waitForDependencies: () => Effect.void,
      warnings: () => Effect.succeed([]),
    })

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const providers = yield* Provider.Service
        const service = Voice.createDefaultService(config, providers)
        return yield* service.transcribe({ audio: webm(), contentType: "audio/webm", durationMs: 1000, hint: "parser" })
      }).pipe(Effect.provide(provider.layer), Effect.provideService(Config.Service, config)),
    )

    expect(result.text).toBe("model transcript")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.mediaType).toBe("audio/webm")
    expect(calls[0]?.providerOptions?.["test"]).toEqual({ prompt: "parser" })
  })

  test("requires Basic auth when the server has a password", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const server = app(Voice.createService(() => Effect.succeed(port().model)), {
      NOCOWBOY_SERVER_PASSWORD: "secret",
      NOCOWBOY_SERVER_USERNAME: "nocowboy",
    })
    const request = upload(tmp.path, webm())
    const anonymous = await server.request("/voice/transcribe", request)
    expect(anonymous.status).toBe(401)

    const wrong = await server.request("/voice/transcribe", {
      ...request,
      headers: { ...request.headers, authorization: `Basic ${Buffer.from("nocowboy:nope").toString("base64")}` },
    })
    expect(wrong.status).toBe(401)

    const ok = await server.request("/voice/transcribe", {
      ...request,
      headers: { ...request.headers, authorization: `Basic ${Buffer.from("nocowboy:secret").toString("base64")}` },
    })
    expect(ok.status).toBe(200)
  })

  test("the production route reports a plain not-configured error without a model", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await defaultApp().request("/voice/transcribe", upload(tmp.path, webm()))
    expect(response.status).toBe(503)
    const body = (await response.json()) as { data: { code: string; message: string } }
    expect(body.data.code).toBe("voice_not_configured")
    expect(body.data.message).toContain("experimental.speech_to_text_model")
  })

  test("logs a route defect at error level without breaking the 400 contract", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const service = Voice.Service.of({
      configured: () => Effect.succeed(true),
      transcribe: () => Effect.die(new Error("boom defect")),
    })

    const response = await app(service).request("/voice/transcribe", upload(tmp.path, webm()))
    expect(response.status).toBe(400)
    expect(((await response.json()) as { data: { code: string } }).data.code).toBe("invalid_request")

    await Bun.sleep(100)
    const logfile = Log.file()
    expect(existsSync(logfile)).toBe(true)
    expect(readFileSync(logfile, "utf8")).toContain("voice.transcribe.defect")
    expect(readFileSync(logfile, "utf8")).toContain("boom defect")
  })

  test("rate limits uploads per client", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const server = app(Voice.createService(() => Effect.succeed(port().model)))
    const send = () =>
      server.request("/voice/transcribe", {
        method: "POST",
        headers: { "x-nocowboy-directory": encodeURIComponent(tmp.path) },
        body: new FormData(),
      })
    for (let index = 0; index < UPLOAD_LIMIT; index++) {
      expect((await send()).status).toBe(400)
    }
    const limited = await send()
    expect(limited.status).toBe(429)
    expect(((await limited.json()) as { data: { code: string } }).data.code).toBe("rate_limited")
  })

  test("the limiter forgets hits after its window and evicts idle keys", () => {
    const evicted: string[] = []
    let now = 0
    const limiter = createUploadRateLimiter({
      max: 2,
      windowMs: 1000,
      now: () => now,
      onEvict: (key) => evicted.push(key),
    })
    expect(limiter.check("phone")).toBe(true)
    expect(limiter.check("phone")).toBe(true)
    expect(limiter.check("phone")).toBe(false)
    now = 1001
    // Another client's request triggers the once-per-window idle sweep.
    expect(limiter.check("tablet")).toBe(true)
    expect(evicted).toEqual(["phone"])
    expect(limiter.check("phone")).toBe(true)
  })

  test("vocabulary splits snake_case and camelCase but keeps acronyms", () => {
    expect(VoiceVocabulary.wordsFromName("build_vocabulary.ts")).toEqual(["build", "vocabulary"])
    expect(VoiceVocabulary.wordsFromName("SSEParser.ts")).toEqual(["SSE", "Parser"])
    expect(VoiceVocabulary.wordsFromName("HTTPServer")).toEqual(["HTTP", "Server"])
    expect(VoiceVocabulary.wordsFromName("getURL")).toEqual(["get", "URL"])
    expect(VoiceVocabulary.wordsFromName("ID")).toEqual(["ID"])
    expect(VoiceVocabulary.wordsFromName("id")).toEqual([])
  })
})
