/**
 * Push-to-talk state machine for voice prompts.
 *
 * DOM-free on purpose: tests drive it with fake recorder/transcriber ports and
 * assert that a transcript only ever lands in the prompt field. Sending is a
 * separate explicit action (`submit`); nothing here calls the sender.
 */

export type VoiceStatus = "idle" | "recording" | "transcribing"

export type VoiceSnapshot = {
  readonly status: VoiceStatus
  readonly prompt: string
  readonly error?: string
}

export type VoiceRecording = {
  readonly audio: Uint8Array
  readonly mimeType: string
  readonly durationMs: number
}

export type RecorderSession = {
  readonly stop: () => Promise<VoiceRecording>
  readonly cancel: () => void
}

export type Recorder = {
  readonly begin: () => Promise<RecorderSession>
}

export type Transcriber = {
  readonly transcribe: (recording: VoiceRecording) => Promise<{ text: string }>
}

export type SpeechFallback = {
  readonly listen: () => Promise<string>
}

export type VoiceInputOptions = {
  readonly recorder?: Recorder
  readonly transcriber?: Transcriber
  /** Injected by the view; called ONLY from `submit()`. */
  readonly submit?: (prompt: string) => Promise<void>
  readonly fallback?: SpeechFallback
}

export class VoiceRequestError extends Error {
  readonly code: string | undefined

  constructor(message: string, code?: string) {
    super(message)
    this.name = "VoiceRequestError"
    this.code = code
  }
}

export const VOICE_NOT_CONFIGURED =
  "Voice is not configured. Set experimental.speech_to_text_model to a speech-to-text model, or use a browser with speech recognition."

export function isNotConfigured(error: unknown): boolean {
  return error instanceof VoiceRequestError && error.code === "voice_not_configured"
}

function message(error: unknown): string {
  if (error instanceof VoiceRequestError) return error.message
  if (error instanceof Error && error.message) return error.message
  return "Voice transcription failed. Try again."
}

function insertIntoPrompt(prompt: string, transcript: string): string {
  const text = transcript.trim()
  if (!text) return prompt
  const current = prompt.replace(/\s+$/, "")
  return current ? `${current} ${text}` : text
}

function supportedError(error: unknown): string {
  if (error instanceof Error && error.name === "NotAllowedError") {
    return "Microphone access was denied. Allow the microphone and hold the button again."
  }
  if (error instanceof Error && error.name === "NotFoundError") {
    return "No microphone was found on this device."
  }
  return message(error)
}

export class VoiceInput {
  readonly #options: VoiceInputOptions
  readonly #listeners = new Set<() => void>()
  #snapshot: VoiceSnapshot = { status: "idle", prompt: "" }
  #session?: RecorderSession
  #generation = 0
  #startToken = 0
  #stopRequested = false
  #disposed = false

  constructor(options: VoiceInputOptions) {
    this.#options = options
  }

  getSnapshot = (): VoiceSnapshot => this.#snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #update(patch: Partial<VoiceSnapshot>) {
    if (this.#disposed) return
    this.#snapshot = { ...this.#snapshot, ...patch }
    for (const listener of this.#listeners) listener()
  }

  /** Hold-to-talk start. A second call while recording is ignored. */
  async start(): Promise<void> {
    if (this.#snapshot.status !== "idle") return
    const recorder = this.#options.recorder
    if (!recorder) {
      this.#update({ status: "idle", error: "Voice recording is not supported by this browser." })
      return
    }
    const token = ++this.#startToken
    this.#stopRequested = false
    this.#update({ status: "recording", error: undefined })
    try {
      const session = await recorder.begin()
      // Cancelled (or superseded) while permission was being granted.
      if (token !== this.#startToken || this.#disposed) {
        session.cancel()
        return
      }
      this.#session = session
      // The button was released before getUserMedia resolved.
      if (this.#stopRequested) {
        this.#stopRequested = false
        await this.#finish(session)
      }
    } catch (error) {
      if (token !== this.#startToken || this.#disposed) return
      this.#session = undefined
      this.#update({ status: "idle", error: supportedError(error) })
    }
  }

  /** Release-to-transcribe. Never submits: the transcript is only inserted. */
  async stop(): Promise<void> {
    if (this.#snapshot.status !== "recording") return
    this.#stopRequested = true
    const session = this.#session
    if (!session) return
    this.#stopRequested = false
    await this.#finish(session)
  }

  async #finish(session: RecorderSession): Promise<void> {
    this.#session = undefined
    this.#stopRequested = false
    const generation = ++this.#generation
    this.#update({ status: "transcribing", error: undefined })
    try {
      const recording = await session.stop()
      const transcriber = this.#options.transcriber
      if (!transcriber) throw new VoiceRequestError("Voice transcription is not configured.")
      const result = await transcriber.transcribe(recording)
      if (generation !== this.#generation || this.#disposed) return
      this.#update({ status: "idle", prompt: insertIntoPrompt(this.#snapshot.prompt, result.text) })
    } catch (error) {
      if (generation !== this.#generation || this.#disposed) return
      await this.#recover(error, generation)
    }
  }

  async #recover(error: unknown, generation: number): Promise<void> {
    const fallback = this.#options.fallback
    if (isNotConfigured(error) && fallback) {
      try {
        const text = await fallback.listen()
        if (generation !== this.#generation || this.#disposed) return
        this.#update({ status: "idle", prompt: insertIntoPrompt(this.#snapshot.prompt, text) })
        return
      } catch (fallbackError) {
        if (generation !== this.#generation || this.#disposed) return
        this.#update({ status: "idle", error: message(fallbackError) })
        return
      }
    }
    this.#update({
      status: "idle",
      error: isNotConfigured(error) ? VOICE_NOT_CONFIGURED : message(error),
    })
  }

  /** Cancel discards the recording and any transcript still in flight. */
  cancel(): void {
    this.#generation++
    this.#startToken++
    this.#stopRequested = false
    const session = this.#session
    this.#session = undefined
    try {
      session?.cancel()
    } catch {
      // A failing cancel must not leave the UI stuck in recording.
    }
    if (this.#snapshot.status !== "idle") this.#update({ status: "idle", error: undefined })
  }

  /** The prompt stays editable — voice only appends to it. */
  setPrompt(prompt: string): void {
    this.#update({ prompt })
  }

  /** Explicit tap only. Returns false when there is nothing to send. */
  async submit(): Promise<boolean> {
    const text = this.#snapshot.prompt.trim()
    if (!text || this.#snapshot.status !== "idle") return false
    const send = this.#options.submit
    if (!send) return false
    try {
      await send(text)
      this.#update({ prompt: "", error: undefined })
      return true
    } catch (error) {
      this.#update({ error: message(error) })
      return false
    }
  }

  dispose(): void {
    this.#disposed = true
    this.#listeners.clear()
    this.cancel()
  }
}

export function createVoiceInput(options: VoiceInputOptions): VoiceInput {
  return new VoiceInput(options)
}
