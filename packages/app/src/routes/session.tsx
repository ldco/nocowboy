import { A, useParams } from "@solidjs/router"
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { Part } from "../components/session-parts"
import StatusPill from "../components/status-pill"
import { useControl } from "../state/context"
import { createBrowserVoice } from "../state/media-recorder"
import { createVoiceInput, type VoiceInput, type VoiceSnapshot } from "../state/voice-input"

export default function SessionView() {
  const params = useParams<{ id: string }>()
  const { control, snapshot } = useControl()

  const [voiceState, setVoiceState] = createSignal<VoiceSnapshot>({ status: "idle", prompt: "" })
  let voice: VoiceInput | undefined
  let unsubscribe: (() => void) | undefined

  onMount(() => {
    const ports = createBrowserVoice({ api: control.api })
    const input = createVoiceInput({
      ...ports,
      // Explicit Send tap only: the recorder never submits anything.
      submit: (prompt) => control.sendPrompt(params.id, prompt),
    })
    voice = input
    setVoiceState(input.getSnapshot())
    unsubscribe = input.subscribe(() => setVoiceState(input.getSnapshot()))
    void control.openSession(params.id)
  })
  onCleanup(() => {
    unsubscribe?.()
    voice?.dispose()
    control.closeSession()
  })

  const row = createMemo(() => snapshot().sessions.find((item) => item.id === params.id))
  const session = createMemo(() => snapshot().sessionInfo ?? row())
  const timeline = () => snapshot().timeline
  const model = createMemo(() => {
    const info = snapshot().sessionInfo
    if (info?.model) return `${info.model.providerID}/${info.model.id}`
    return row()?.model
  })
  const status = createMemo(() => row()?.status ?? { type: "idle" })

  return (
    <section class="screen session-screen">
      <div class="screen-toolbar">
        <A class="back-link" href="/sessions">
          ← Sessions
        </A>
        <Show when={snapshot().openSessionID}>
          <button
            type="button"
            class="button button-danger"
            onClick={() => control.abortOpenSession().catch(() => undefined)}
          >
            Stop
          </button>
        </Show>
      </div>

      <p class="eyebrow">Step 3 of 3</p>
      <h1 class="session-heading">{session()?.title ?? params.id}</h1>
      <div class="session-meta session-meta-large">
        <StatusPill status={status()} />
        <span>{model() ?? "model unknown"}</span>
        <span>${(session()?.cost ?? 0).toFixed(4)}</span>
        <span class="stream-state" data-live={snapshot().streaming}>
          <span class="status-dot" aria-hidden="true" />
          {snapshot().streaming ? "Streaming" : snapshot().reconnecting ? "Reconnecting" : "Offline"}
        </span>
      </div>

      <Show when={snapshot().error}>
        <p class="error" role="alert">{snapshot().error}</p>
      </Show>

      <Show when={timeline().messages.length === 0}>
        <p class="muted">Waiting for the first message…</p>
      </Show>

      <div class="timeline">
        <For each={timeline().messages}>
          {(message) => (
            <article class="message" data-role={message.role}>
              <header class="message-head">
                <span>{message.role}</span>
                <Show when={message.model}>
                  <span>{message.model}</span>
                </Show>
                <Show when={typeof message.cost === "number" && message.cost > 0}>
                  <span>${message.cost?.toFixed(4)}</span>
                </Show>
              </header>
              <For each={message.partIDs}>{(partID) => <Part part={timeline().parts[partID]} />}</For>
            </article>
          )}
        </For>
      </div>

      <div class="composer">
        <Show when={voiceState().error}>
          <p class="error" role="alert">
            {voiceState().error}
          </p>
        </Show>
        <Show when={voiceState().status === "transcribing"}>
          <p class="muted" role="status">
            Transcribing…
          </p>
        </Show>
        <textarea
          class="prompt-input"
          rows={3}
          placeholder="Type a prompt, or hold the microphone and speak."
          aria-label="Prompt"
          value={voiceState().prompt}
          onInput={(event) => voice?.setPrompt(event.currentTarget.value)}
        />
        <div class="composer-actions">
          <button
            type="button"
            class="button voice-button"
            data-recording={voiceState().status === "recording"}
            aria-pressed={voiceState().status === "recording"}
            disabled={voiceState().status === "transcribing"}
            onPointerDown={(event) => {
              event.preventDefault()
              // Keep pointerup on this button even if the finger drifts out.
              event.currentTarget.setPointerCapture?.(event.pointerId)
              void voice?.start()
            }}
            onPointerUp={(event) => {
              event.currentTarget.releasePointerCapture?.(event.pointerId)
              void voice?.stop()
            }}
            onPointerCancel={() => voice?.cancel()}
            onBlur={() => {
              if (voiceState().status === "recording") void voice?.stop()
            }}
            onKeyDown={(event) => {
              if (event.key === " " || event.key === "Enter") {
                event.preventDefault()
                void voice?.start()
              }
            }}
            onKeyUp={(event) => {
              if (event.key === " " || event.key === "Enter") void voice?.stop()
            }}
          >
            {voiceState().status === "recording"
              ? "● Release to stop"
              : voiceState().status === "transcribing"
                ? "Transcribing…"
                : "🎙 Hold to talk"}
          </button>
          <Show when={voiceState().status !== "idle"}>
            <button type="button" class="button button-secondary" onClick={() => voice?.cancel()}>
              Cancel
            </button>
          </Show>
          <button
            type="button"
            class="button button-primary"
            disabled={voiceState().prompt.trim().length === 0 || voiceState().status !== "idle"}
            onClick={() => void voice?.submit()}
          >
            Send
          </button>
        </div>
      </div>
    </section>
  )
}
