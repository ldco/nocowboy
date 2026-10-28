import { experimental_transcribe } from "ai"
import { Context, Effect, Schema } from "effect"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"

/**
 * Voice prompts from the phone.
 *
 * The handler only parses the multipart request. All audio validation, the
 * throwaway temp file and the provider call live here, behind a model port so
 * tests can exercise the whole path without touching a provider.
 */

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024
export const MAX_AUDIO_MS = 120_000
/** Multipart framing, field values and the file name stay well below this. */
export const MAX_REQUEST_BYTES = MAX_AUDIO_BYTES + 1024 * 1024

export type AudioFormat = "webm" | "mp4" | "ogg" | "aac"

const FORMATS: Record<AudioFormat, { ext: string; mediaType: string }> = {
  webm: { ext: "webm", mediaType: "audio/webm" },
  mp4: { ext: "m4a", mediaType: "audio/mp4" },
  ogg: { ext: "ogg", mediaType: "audio/ogg" },
  aac: { ext: "aac", mediaType: "audio/aac" },
}

/** MediaRecorder uses `audio/webm;codecs=opus`; Safari produces mp4/aac. */
const CONTENT_TYPES: Record<string, AudioFormat> = {
  "audio/webm": "webm",
  "video/webm": "webm",
  "audio/ogg": "ogg",
  "application/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/mp4": "mp4",
  "video/mp4": "mp4",
  "audio/m4a": "mp4",
  "audio/x-m4a": "mp4",
  "audio/aac": "aac",
  "audio/aacp": "aac",
  "audio/x-aac": "aac",
}

export function formatFromContentType(contentType: string): AudioFormat | undefined {
  const base = contentType.split(";")[0]?.trim().toLowerCase()
  return base ? CONTENT_TYPES[base] : undefined
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

/** Sniff enough to reject a renamed text file before it reaches a provider. */
export function formatFromBytes(bytes: Uint8Array): AudioFormat | undefined {
  if (bytes.length < 12) {
    if (bytes.length >= 4 && ascii(bytes, 0, 4) === "OggS") return "ogg"
    return undefined
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "webm"
  if (ascii(bytes, 4, 4) === "ftyp") return "mp4"
  if (ascii(bytes, 0, 4) === "OggS") return "ogg"
  if (bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0) return "aac"
  return undefined
}

export class VoiceError extends Schema.TaggedErrorClass<VoiceError>()("VoiceTranscriptionError", {
  status: Schema.Literals([400, 413, 429, 502, 503]),
  code: Schema.String,
  message: Schema.String,
}) {}

export const NOT_CONFIGURED_MESSAGE =
  "Voice input is not configured. Set experimental.speech_to_text_model in nocowboy.json to a speech-to-text model (for example openai/whisper-1)."

export type AudioUpload = {
  readonly audio: Uint8Array
  readonly contentType: string
  readonly durationMs?: number
}

export type TranscribeInput = AudioUpload & { readonly hint?: string }

export function validateAudio(input: AudioUpload): VoiceError | undefined {
  if (input.audio.byteLength === 0) {
    return new VoiceError({ status: 400, code: "empty_audio", message: "The recording is empty. Hold the button while you speak, then release." })
  }
  if (input.audio.byteLength > MAX_AUDIO_BYTES) {
    return new VoiceError({
      status: 413,
      code: "audio_too_large",
      message: `The recording is too large (${Math.ceil(input.audio.byteLength / 1024 / 1024)} MB). The limit is ${MAX_AUDIO_BYTES / 1024 / 1024} MB.`,
    })
  }
  if (input.durationMs !== undefined) {
    if (!Number.isFinite(input.durationMs) || input.durationMs < 0) {
      return new VoiceError({ status: 400, code: "invalid_duration", message: "duration_ms must be a non-negative number." })
    }
    if (input.durationMs > MAX_AUDIO_MS) {
      return new VoiceError({
        status: 413,
        code: "audio_too_long",
        message: `The recording is too long (${Math.round(input.durationMs / 1000)}s). The limit is ${MAX_AUDIO_MS / 1000}s.`,
      })
    }
  }
  const declared = formatFromContentType(input.contentType)
  if (!declared) {
    return new VoiceError({
      status: 400,
      code: "unsupported_audio_type",
      message: "Unsupported audio type. Send webm/opus (audio/webm) or mp4/aac (audio/mp4).",
    })
  }
  const detected = formatFromBytes(input.audio)
  if (!detected) {
    return new VoiceError({
      status: 400,
      code: "corrupt_audio",
      message: `The upload is not a valid ${declared.toUpperCase()} recording. Record again and retry.`,
    })
  }
  if (detected !== declared) {
    return new VoiceError({
      status: 400,
      code: "audio_type_mismatch",
      message: `The declared type (${declared}) does not match the audio bytes (${detected}). Send the recording with its real media type.`,
    })
  }
  return undefined
}

export type TranscriptionRequest = {
  /** Absolute path to a private temp file, removed as soon as the port settles. */
  readonly audioPath: string
  readonly mediaType: string
  readonly hint?: string
}

export type ModelPort = {
  readonly model: string
  readonly transcribe: (input: TranscriptionRequest) => Promise<string>
}

export type TranscribeOptions = {
  /** Overridden by tests; never a project path. */
  readonly tempRoot?: string
}

/**
 * Validate, write the upload outside the project, hand the path to the port
 * and remove it no matter what. Audio bytes are never logged or persisted.
 */
export async function transcribeAudio(
  input: TranscribeInput,
  port: ModelPort,
  options: TranscribeOptions = {},
): Promise<{ text: string; model: string }> {
  const invalid = validateAudio(input)
  if (invalid) throw invalid
  const format = formatFromContentType(input.contentType)!
  const dir = await mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), "nocowboy-voice-"))
  const audioPath = path.join(dir, `audio.${FORMATS[format].ext}`)
  try {
    await writeFile(audioPath, input.audio, { mode: 0o600 })
    const text = (await port.transcribe({ audioPath, mediaType: FORMATS[format].mediaType, hint: input.hint })).trim()
    return { text, model: port.model }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export interface Interface {
  readonly configured: () => Effect.Effect<boolean>
  readonly transcribe: (input: TranscribeInput) => Effect.Effect<{ text: string; model: string }, VoiceError>
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/VoiceTranscription") {}

function failure(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause)
  return new VoiceError({ status: 502, code: "transcription_failed", message: `Transcription failed: ${message}` })
}

/** Build the service around a port resolver; tests pass their own resolver. */
export function createService(resolve: () => Effect.Effect<ModelPort | undefined, VoiceError>): Interface {
  return Service.of({
    configured: () =>
      resolve().pipe(
        Effect.map((port) => port !== undefined),
        Effect.catch(() => Effect.succeed(false)),
      ),
    transcribe: (input) =>
      Effect.gen(function* () {
        const port = yield* resolve()
        if (!port) return yield* new VoiceError({ status: 503, code: "voice_not_configured", message: NOT_CONFIGURED_MESSAGE })
        return yield* Effect.tryPromise({
          try: () => transcribeAudio(input, port),
          catch: (error) => (error instanceof VoiceError ? error : failure(error)),
        })
      }),
  })
}

/**
 * Build the production service from already-resolved config/provider services.
 * `experimental.speech_to_text_model` is resolved as `provider/model` into an
 * AI SDK transcription model; the provider call is `experimental_transcribe`.
 */
export function createDefaultService(config: Config.Interface, providers: Provider.Interface): Interface {
  const resolve = () =>
    Effect.gen(function* () {
      const cfg = yield* config.get()
      const id = cfg.experimental?.speech_to_text_model?.trim()
      if (!id) return undefined
      const parsed = Provider.parseModel(id)
      let model = yield* providers
        .getModel(parsed.providerID, parsed.modelID)
        .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      if (!model) {
        // Transcription models (openai/whisper-1) are usually absent from the
        // chat-model catalog. Reuse the provider's SDK/options with the
        // requested transcription model id instead of declaring it missing.
        const provider = yield* providers
          .getProvider(parsed.providerID)
          .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        const template = provider ? Object.values(provider.models)[0] : undefined
        if (!template) {
          return yield* new VoiceError({
            status: 503,
            code: "speech_model_unavailable",
            message: `Speech-to-text model "${id}" is not available for provider "${parsed.providerID}". Check experimental.speech_to_text_model and the provider credentials.`,
          })
        }
        model = {
          ...template,
          id: parsed.modelID,
          name: parsed.modelID,
          api: { ...template.api, id: parsed.modelID },
        }
      }
      const transcription = yield* providers
        .getTranscription(model)
        .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      if (!transcription) {
        return yield* new VoiceError({
          status: 503,
          code: "speech_model_unavailable",
          message: `Provider "${parsed.providerID}" cannot transcribe with model "${parsed.modelID}". Choose a provider that exposes a transcription model.`,
        })
      }
      return {
        model: id,
        transcribe: async (request: TranscriptionRequest) => {
          const audio = await readFile(request.audioPath)
          // AI SDK v6 sniffs the media type from bytes and ISO-BMFF files
          // (mp4/aac from Safari) carry a size box before `ftyp`, so pin the
          // media type the client declared to the model call.
          const wrapped = {
            ...transcription,
            doGenerate: (options: Parameters<typeof transcription.doGenerate>[0]) =>
              transcription.doGenerate({ ...options, mediaType: request.mediaType }),
          }
          const result = await experimental_transcribe({
            model: wrapped,
            audio,
            providerOptions: request.hint ? { [parsed.providerID]: { prompt: request.hint } } : undefined,
            maxRetries: 0,
          })
          return result.text
        },
      } satisfies ModelPort
    })

  return createService(resolve)
}

export * as VoiceTranscription from "./transcribe"
