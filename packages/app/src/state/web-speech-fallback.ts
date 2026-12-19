import { VoiceRequestError, type SpeechFallback } from "./voice-input"

type RecognitionResultLike = {
  readonly isFinal: boolean
  readonly 0: { readonly transcript: string }
}

type RecognitionEventLike = {
  readonly resultIndex: number
  readonly results: ArrayLike<RecognitionResultLike>
}

type RecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: RecognitionEventLike) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type RecognitionConstructor = new () => RecognitionLike

function recognitionConstructor(): RecognitionConstructor | undefined {
  const scope = globalThis as typeof globalThis & {
    SpeechRecognition?: RecognitionConstructor
    webkitSpeechRecognition?: RecognitionConstructor
  }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition
}

/** AC6 fallback: use Web Speech API when the server has no speech model. */
export function createWebSpeechFallback(): SpeechFallback | undefined {
  const Recognition = recognitionConstructor()
  if (!Recognition) return undefined
  return {
    listen: () =>
      new Promise<string>((resolve, reject) => {
        const recognition = new Recognition()
        recognition.lang = typeof navigator !== "undefined" ? navigator.language : "ru-RU"
        recognition.continuous = false
        recognition.interimResults = false
        let text = ""
        recognition.onresult = (event) => {
          for (let index = event.resultIndex; index < event.results.length; index++) {
            const result = event.results[index]
            if (result?.isFinal) text += result[0].transcript
          }
        }
        recognition.onerror = (event) => {
          reject(new VoiceRequestError(event.error === "not-allowed" ? "Microphone access was denied." : "Speech recognition failed."))
        }
        recognition.onend = () => {
          const trimmed = text.trim()
          if (trimmed) resolve(trimmed)
          else reject(new VoiceRequestError("No speech was recognized. Try again."))
        }
        recognition.start()
      }),
  }
}
