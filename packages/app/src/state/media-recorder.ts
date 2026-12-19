import { ApiError, type ApiClient } from "../api/client"
import {
  VoiceRequestError,
  type Recorder,
  type RecorderSession,
  type Transcriber,
  type VoiceRecording,
} from "./voice-input"

/**
 * Thin browser bindings. All decision making lives in `voice-input.ts`; this
 * file only touches MediaRecorder, getUserMedia and SpeechRecognition.
 */

const PREFERRED_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/aac"]

export function pickMimeType(supported: (type: string) => boolean): string | undefined {
  return PREFERRED_TYPES.find((type) => supported(type))
}

function browserSupport() {
  if (typeof navigator === "undefined") return undefined
  if (!navigator.mediaDevices?.getUserMedia) return undefined
  if (typeof MediaRecorder === "undefined") return undefined
  return navigator.mediaDevices
}

export function createBrowserRecorder(): Recorder | undefined {
  const media = browserSupport()
  if (!media) return undefined
  return {
    async begin(): Promise<RecorderSession> {
      const stream = await media.getUserMedia({ audio: true })
      const mimeType = pickMimeType((type) => MediaRecorder.isTypeSupported(type))
      let recorder: MediaRecorder
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      } catch (error) {
        for (const track of stream.getTracks()) track.stop()
        throw error
      }
      const chunks: Blob[] = []
      const started = Date.now()
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data)
      }
      recorder.start()
      const release = () => {
        for (const track of stream.getTracks()) track.stop()
      }
      const session: RecorderSession = {
        stop: () =>
          new Promise<VoiceRecording>((resolve, reject) => {
            const finish = () => {
              release()
              const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" })
              void blob
                .arrayBuffer()
                .then((buffer) =>
                  resolve({
                    audio: new Uint8Array(buffer),
                    mimeType: blob.type || "audio/webm",
                    durationMs: Date.now() - started,
                  }),
                )
                .catch(reject)
            }
            if (recorder.state === "inactive") {
              finish()
              return
            }
            recorder.onstop = finish
            recorder.onerror = () => {
              release()
              reject(new VoiceRequestError("The microphone stopped unexpectedly. Try again."))
            }
            recorder.stop()
          }),
        cancel: () => {
          try {
            if (recorder.state !== "inactive") {
              recorder.ondataavailable = null
              recorder.onstop = null
              recorder.stop()
            }
          } finally {
            release()
          }
        },
      }
      return session
    },
  }
}

function voiceError(error: ApiError) {
  let code: string | undefined
  let message = error.message
  try {
    const parsed = JSON.parse(error.body) as { data?: { code?: string; message?: string } }
    code = parsed.data?.code
    if (parsed.data?.message) message = parsed.data.message
  } catch {
    // Non-JSON bodies keep the ApiError message.
  }
  return new VoiceRequestError(message, code)
}

function extension(mimeType: string) {
  const base = mimeType.split(";")[0]?.trim().toLowerCase()
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a") return "m4a"
  if (base === "audio/aac") return "aac"
  if (base === "audio/ogg") return "ogg"
  return "webm"
}

export function createServerTranscriber(api: ApiClient): Transcriber {
  return {
    async transcribe(recording) {
      try {
        return await api.transcribeVoice({
          audio: recording.audio,
          mimeType: recording.mimeType,
          durationMs: recording.durationMs,
          name: `voice.${extension(recording.mimeType)}`,
        })
      } catch (error) {
        if (error instanceof ApiError) throw voiceError(error)
        throw error
      }
    },
  }
}

import { createWebSpeechFallback } from "./web-speech-fallback"
export { createWebSpeechFallback }

/** One constructor for the view: server transcription, browser fallback. */
export function createBrowserVoice(options: { api: ApiClient }) {
  return {
    recorder: createBrowserRecorder(),
    transcriber: createServerTranscriber(options.api),
    fallback: createWebSpeechFallback(),
  }
}
