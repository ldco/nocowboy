import { Config } from "@/config/config"
import { InstanceRef } from "@/effect/instance-ref"
import * as Log from "@nocowboy/core/util/log"
import { Voice, VoiceVocabulary } from "@/nocowboy/voice"
import { Provider } from "@/provider/provider"
import { Effect, FileSystem, Option, Stream } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse, Multipart } from "effect/unstable/http"

const root = "/voice"
const log = Log.create({ service: "voice" })

export const VoicePaths = {
  transcribe: `${root}/transcribe`,
} as const

export const UPLOAD_LIMIT = 20
export const UPLOAD_WINDOW_MS = 60_000
const MAX_FIELDS = 8
const MAX_FIELD_SIZE = 16 * 1024

export type UploadRateLimiter = {
  readonly check: (key: string) => boolean
}

type UploadRateLimiterOptions = {
  max?: number
  windowMs?: number
  now?: () => number
  /** @internal test hook: observes keys removed by the idle sweep. */
  onEvict?: (key: string) => void
}

/**
 * In-memory sliding window; one instance per route layer (per server).
 *
 * Expired keys are removed: the checked key as soon as its window empties, and
 * every other key on a once-per-window sweep, so a long-lived server does not
 * accumulate one map entry per client address.
 */
export function createUploadRateLimiter(options: UploadRateLimiterOptions = {}): UploadRateLimiter {
  const max = options.max ?? UPLOAD_LIMIT
  const windowMs = options.windowMs ?? UPLOAD_WINDOW_MS
  const now = options.now ?? Date.now
  const hits = new Map<string, number[]>()
  let lastSweep = now()

  const sweep = (at: number) => {
    for (const [key, times] of hits) {
      const recent = times.filter((time) => at - time < windowMs)
      if (recent.length === 0) {
        hits.delete(key)
        options.onEvict?.(key)
        continue
      }
      if (recent.length !== times.length) hits.set(key, recent)
    }
  }

  return {
    check(key) {
      const at = now()
      if (at - lastSweep >= windowMs) {
        sweep(at)
        lastSweep = at
      }
      const recent = (hits.get(key) ?? []).filter((time) => at - time < windowMs)
      if (recent.length === 0 && hits.has(key)) {
        hits.delete(key)
        options.onEvict?.(key)
      }
      if (recent.length >= max) {
        hits.set(key, recent)
        return false
      }
      recent.push(at)
      hits.set(key, recent)
      return true
    },
  }
}

function nameFor(status: Voice.VoiceError["status"]) {
  switch (status) {
    case 413:
      return "PayloadTooLarge"
    case 429:
      return "TooManyRequests"
    case 502:
      return "BadGateway"
    case 503:
      return "ServiceUnavailable"
    default:
      return "BadRequest"
  }
}

export function voiceErrorResponse(error: Voice.VoiceError) {
  return HttpServerResponse.jsonUnsafe(
    { name: nameFor(error.status), data: { code: error.code, message: error.message } },
    { status: error.status },
  )
}

function jsonError(status: 400 | 413 | 429, code: string, message: string) {
  return voiceErrorResponse(new Voice.VoiceError({ status, code, message }))
}

type Upload = {
  readonly audio?: Uint8Array
  readonly contentType?: string
  readonly durationMs?: number
}

function field(parts: ReadonlyArray<Multipart.Part>, key: string): string | undefined {
  for (const part of parts) {
    if (part._tag === "Field" && part.key === key) return part.value
  }
  return undefined
}

function multipartStatus(error: unknown): 400 | 413 {
  if (error && typeof error === "object" && "_tag" in error && error._tag === "MultipartError") {
    const reason = (error as { reason?: { _tag?: string } }).reason?._tag
    if (reason === "FileTooLarge" || reason === "BodyTooLarge" || reason === "TooManyParts") return 413
  }
  return 400
}

function parseDuration(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

/**
 * Read the multipart body with hard limits. The audio stays in memory only
 * until `Voice.transcribe` writes it to a throwaway temp file off-project.
 */
const readUpload = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const parts = Array.from(
      yield* request.multipartStream.pipe(
        Stream.runCollect,
        Effect.provideService(Multipart.MaxFileSize, Voice.MAX_AUDIO_BYTES + 1024),
        Effect.provideService(Multipart.MaxParts, MAX_FIELDS + 1),
        Effect.provideService(Multipart.MaxFieldSize, MAX_FIELD_SIZE),
        Effect.provideService(HttpIncomingMessage.MaxBodySize, FileSystem.Size(Voice.MAX_REQUEST_BYTES)),
      ),
    )
    const upload: { audio?: Uint8Array; contentType?: string; durationMs?: number } = {}
    for (const part of parts) {
      if (part._tag !== "File" || part.key !== "audio") continue
      upload.audio = yield* part.contentEffect
      upload.contentType = part.contentType
      break
    }
    upload.durationMs = parseDuration(field(parts, "duration_ms"))
    return upload satisfies Upload
  })

function invalidMultipart(status: 400 | 413) {
  return status === 413
    ? jsonError(413, "payload_too_large", `The recording exceeds the ${Voice.MAX_AUDIO_BYTES / 1024 / 1024} MB limit.`)
    : jsonError(400, "invalid_multipart", "The request body must be multipart/form-data with an `audio` file recording.")
}

function transcribeUpload(request: HttpServerRequest.HttpServerRequest, speech: Voice.Interface) {
  return Effect.gen(function* () {
    const parsed = yield* readUpload(request).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, status: multipartStatus(error) })),
    )
    if (!parsed.ok) return invalidMultipart(parsed.status)

    const upload = parsed.value
    if (!upload.audio) {
      return jsonError(
        400,
        "missing_audio",
        "No `audio` file in the request. Record a voice prompt and send it as the `audio` field.",
      )
    }
    if (upload.durationMs !== undefined && Number.isNaN(upload.durationMs)) {
      return jsonError(400, "invalid_duration", "duration_ms must be a non-negative number.")
    }

    const instance = yield* InstanceRef
    const hint = instance
      ? yield* Effect.promise(() => VoiceVocabulary.buildVocabulary(instance.directory)).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        )
      : undefined

    const result = yield* speech.transcribe({
      audio: upload.audio,
      contentType: upload.contentType ?? "application/octet-stream",
      durationMs: upload.durationMs,
      hint,
    })
    return HttpServerResponse.jsonUnsafe({ text: result.text })
  })
}

function remoteKey(request: HttpServerRequest.HttpServerRequest) {
  return Option.getOrElse(request.remoteAddress, () => "unknown")
}

/**
 * Raw route, like the PTY websocket: multipart bodies are not part of the
 * typed HttpApi request model. Auth, workspace routing and instance context
 * come from the same router middleware as every other instance route.
 */
export const voiceRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const providers = yield* Provider.Service
    // Tests provide Voice.Service directly; production builds it from config.
    const speech =
      Option.getOrUndefined(yield* Effect.serviceOption(Voice.Service)) ?? Voice.createDefaultService(config, providers)
    const limiter = createUploadRateLimiter()

    yield* router.add("POST", VoicePaths.transcribe, (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const declared = Number(request.headers["content-length"] ?? "0")
        if (Number.isFinite(declared) && declared > Voice.MAX_REQUEST_BYTES) {
          return jsonError(
            413,
            "payload_too_large",
            `The request is too large. The recording limit is ${Voice.MAX_AUDIO_BYTES / 1024 / 1024} MB.`,
          )
        }
        if (!limiter.check(remoteKey(request))) {
          return jsonError(429, "rate_limited", `Too many voice uploads. Try again in ${UPLOAD_WINDOW_MS / 1000}s.`)
        }
        return yield* transcribeUpload(request, speech)
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed(
            error instanceof Voice.VoiceError
              ? voiceErrorResponse(error)
              : jsonError(400, "invalid_request", "The recording could not be transcribed."),
          ),
        ),
        Effect.catchDefect((defect) =>
          Effect.promise(async () => {
            // Keep the client contract (never 500) but leave a trace. Never
            // include audio bytes or the transcript: only the defect itself.
            log.error("voice.transcribe.defect", {
              error: defect instanceof Error ? { name: defect.name, message: defect.message } : defect,
            })
            // Make the trace durable before answering so a client-side retry
            // or process exit cannot strand the defect in the write queue.
            await Log.flush()
            return jsonError(400, "invalid_request", "The recording could not be transcribed.")
          }),
        ),
      ),
    )
  }),
)
