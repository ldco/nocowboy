import { describe, expect, mock, test } from "bun:test"
import {
  VoiceInput,
  VoiceRequestError,
  VOICE_NOT_CONFIGURED,
  type RecorderSession,
  type VoiceRecording,
} from "../src/state/voice-input"

const recording: VoiceRecording = {
  audio: new Uint8Array([1, 2, 3]),
  mimeType: "audio/webm",
  durationMs: 1200,
}

function recorder(result: VoiceRecording = recording) {
  const session: RecorderSession = {
    stop: mock(async () => result),
    cancel: mock(() => {}),
  }
  return {
    session,
    port: { begin: mock(async () => session) },
  }
}

function transcriber(text = "fix the parser test", error?: unknown) {
  return {
    transcribe: mock(async () => {
      if (error) throw error
      return { text }
    }),
  }
}

describe("voice prompt state machine", () => {
  test("record → stop puts the transcript in the prompt for editing", async () => {
    const rec = recorder()
    const tr = transcriber("add a parser test")
    const submit = mock(async () => {})
    const voice = new VoiceInput({ recorder: rec.port, transcriber: tr, submit })

    await voice.start()
    expect(voice.getSnapshot().status).toBe("recording")
    await voice.stop()

    expect(voice.getSnapshot()).toEqual({ status: "idle", prompt: "add a parser test", error: undefined })
    expect(submit).not.toHaveBeenCalled()

    voice.setPrompt("add a parser test for the voice route")
    expect(voice.getSnapshot().prompt).toBe("add a parser test for the voice route")
  })

  test("cancel discards the recording and never transcribes", async () => {
    const rec = recorder()
    const tr = transcriber()
    const submit = mock(async () => {})
    const voice = new VoiceInput({ recorder: rec.port, transcriber: tr, submit })

    await voice.start()
    voice.cancel()

    expect(rec.session.cancel).toHaveBeenCalledTimes(1)
    expect(rec.session.stop).not.toHaveBeenCalled()
    expect(tr.transcribe).not.toHaveBeenCalled()
    expect(voice.getSnapshot()).toEqual({ status: "idle", prompt: "", error: undefined })
    expect(submit).not.toHaveBeenCalled()
  })

  test("nothing is sent until an explicit submit tap", async () => {
    const rec = recorder()
    const tr = transcriber("transcribed words")
    const submit = mock(async () => {})
    const voice = new VoiceInput({ recorder: rec.port, transcriber: tr, submit })

    await voice.start()
    await voice.stop()
    expect(submit).not.toHaveBeenCalled()

    const sent = await voice.submit()
    expect(sent).toBe(true)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith("transcribed words")
    expect(voice.getSnapshot().prompt).toBe("")
  })

  test("submitting an empty prompt does nothing", async () => {
    const submit = mock(async () => {})
    const voice = new VoiceInput({ submit })
    expect(await voice.submit()).toBe(false)
    expect(submit).not.toHaveBeenCalled()
  })

  test("falls back to Web Speech when the server has no speech model", async () => {
    const rec = recorder()
    const tr = transcriber(undefined, new VoiceRequestError("voice is not configured", "voice_not_configured"))
    const fallback = { listen: mock(async () => "fallback transcript") }
    const voice = new VoiceInput({ recorder: rec.port, transcriber: tr, fallback })

    await voice.start()
    await voice.stop()

    expect(fallback.listen).toHaveBeenCalledTimes(1)
    expect(voice.getSnapshot()).toEqual({ status: "idle", prompt: "fallback transcript", error: undefined })
  })

  test("says plainly that voice is not configured without a fallback", async () => {
    const rec = recorder()
    const tr = transcriber(undefined, new VoiceRequestError("voice is not configured", "voice_not_configured"))
    const voice = new VoiceInput({ recorder: rec.port, transcriber: tr })

    await voice.start()
    await voice.stop()

    expect(voice.getSnapshot().status).toBe("idle")
    expect(voice.getSnapshot().error).toBe(VOICE_NOT_CONFIGURED)
    expect(voice.getSnapshot().prompt).toBe("")
  })

  test("releasing before the microphone resolves still transcribes", async () => {
    const rec = recorder()
    let resolveBegin: (session: RecorderSession) => void = () => {}
    const begin = new Promise<RecorderSession>((done) => {
      resolveBegin = done
    })
    const voice = new VoiceInput({
      recorder: { begin: mock(() => begin) },
      transcriber: transcriber("released early"),
    })

    const starting = voice.start()
    await voice.stop()
    resolveBegin(rec.session)
    await starting

    expect(voice.getSnapshot()).toEqual({ status: "idle", prompt: "released early", error: undefined })
    expect(rec.session.stop).toHaveBeenCalledTimes(1)
  })

  test("cancel while transcribing discards the late transcript", async () => {
    const rec = recorder()
    let resolve: (value: { text: string }) => void = () => {}
    const pending = new Promise<{ text: string }>((done) => {
      resolve = done
    })
    const voice = new VoiceInput({
      recorder: rec.port,
      transcriber: { transcribe: mock(() => pending) },
    })

    await voice.start()
    const stopping = voice.stop()
    expect(voice.getSnapshot().status).toBe("transcribing")
    voice.cancel()
    resolve({ text: "late transcript" })
    await stopping

    expect(voice.getSnapshot().prompt).toBe("")
    expect(voice.getSnapshot().status).toBe("idle")
  })

  test("a denied microphone surfaces an actionable error", async () => {
    const denied = Object.assign(new Error("denied"), { name: "NotAllowedError" })
    const voice = new VoiceInput({
      recorder: { begin: mock(async () => Promise.reject(denied)) },
      transcriber: transcriber(),
    })

    await voice.start()

    expect(voice.getSnapshot().status).toBe("idle")
    expect(voice.getSnapshot().error).toContain("Allow the microphone")
  })
})
