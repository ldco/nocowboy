import { A, useNavigate } from "@solidjs/router"
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { createLocalDraftStore, draftKeyFor } from "../state/draft-store"
import { resolveInputHeight, watchKeyboard } from "../state/keyboard"
import { createBrowserVoice } from "../state/media-recorder"
import { createPromptComposer, type ComposerSnapshot } from "../state/prompt-composer"
import { createVoiceInput, type VoiceInput, type VoiceSnapshot } from "../state/voice-input"
import { useControl } from "../state/context"

export type ComposerPanelProps = {
  /** Existing session. Omitted on `/compose`, where the first send creates one. */
  sessionID?: string
  onSent?: (sessionID: string) => void
}

/** Model ids may contain `/` and `:`, so the select value is a JSON pair. */
function modelKey(providerID: string, modelID: string): string {
  return JSON.stringify([providerID, modelID])
}

function modelValue(snapshot: ComposerSnapshot): string {
  const model = snapshot.model
  return model ? modelKey(model.providerID, model.modelID) : ""
}

/**
 * Text composer shared by the session view and the new-task screen.
 *
 * Every decision (send, queue, retry, draft) lives in `prompt-composer.ts`;
 * this component only binds inputs, the microphone and the visual viewport.
 */
export function ComposerPanel(props: ComposerPanelProps) {
  const { control, snapshot } = useControl()
  const composer = createPromptComposer({
    api: control.api,
    draftKey: draftKeyFor(props.sessionID, snapshot().directory),
    sessionID: props.sessionID,
    store: createLocalDraftStore(),
    busy: () => {
      if (!props.sessionID) return false
      const row = snapshot().sessions.find((item) => item.id === props.sessionID)
      return row?.status.type === "busy" || row?.status.type === "retry"
    },
    onSessionCreated: () => {
      void control.refreshSessions()
    },
  })

  const voice: VoiceInput = createVoiceInput({
    ...createBrowserVoice({ api: control.api }),
    // The recorder never sends. Its explicit submit only moves text into the
    // composer if some caller ever invokes it.
    submit: async (prompt) => {
      composer.setText(prompt)
    },
  })

  const [state, setState] = createSignal<ComposerSnapshot>(composer.getSnapshot())
  const unsubscribe = composer.subscribe(() => {
    const next = composer.getSnapshot()
    setState(next)
    // Keep the voice machine's editable prompt equal to the field, so a
    // transcript never resurrects text that was just sent or cleared.
    if (voice.getSnapshot().status === "idle" && voice.getSnapshot().prompt !== next.text) {
      voice.setPrompt(next.text)
    }
  })
  composer.restore()
  void composer.loadCatalog()

  const [voiceState, setVoiceState] = createSignal<VoiceSnapshot>(voice.getSnapshot())
  const unsubscribeVoice = voice.subscribe(() => {
    const next = voice.getSnapshot()
    setVoiceState(next)
    if (next.status === "idle" && next.prompt && next.prompt !== composer.getSnapshot().text) {
      composer.setText(next.prompt)
    }
  })

  let textarea: HTMLTextAreaElement | undefined
  let cameraInput: HTMLInputElement | undefined
  let fileInput: HTMLInputElement | undefined

  const stopKeyboard =
    typeof window === "undefined"
      ? () => {}
      : watchKeyboard(window, (name, value) => document.documentElement.style.setProperty(name, value))

  createEffect(() => {
    // Track the text so the field re-measures on every edit.
    void state().text
    const element = textarea
    if (!element) return
    element.style.height = "auto"
    const next = resolveInputHeight(element.scrollHeight)
    element.style.height = `${next.height}px`
    element.dataset.scrolls = String(next.scrolls)
  })

  createEffect(() => {
    // Queue flushes when the busy session turns idle. Wait for the session
    // list first: an unknown status must not look like an idle session.
    if (!snapshot().sessionsLoaded) return
    if (state().status === "queued" && !busySession()) void composer.flushQueued()
  })

  onCleanup(() => {
    unsubscribe()
    unsubscribeVoice()
    stopKeyboard()
    voice.dispose()
    composer.dispose()
  })

  function busySession(): boolean {
    if (!props.sessionID) return false
    const row = snapshot().sessions.find((item) => item.id === props.sessionID)
    return row?.status.type === "busy" || row?.status.type === "retry"
  }

  async function send(): Promise<void> {
    const sent = await composer.submit()
    const id = composer.getSnapshot().sessionID
    if (!sent || props.sessionID || !id) return
    props.onSent?.(id)
  }

  function pickModel(value: string): void {
    if (!value) {
      composer.setModel(undefined)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      return
    }
    if (!Array.isArray(parsed) || parsed.length !== 2) return
    const [providerID, modelID] = parsed
    if (typeof providerID !== "string" || typeof modelID !== "string") return
    composer.setModel({ providerID, modelID })
  }

  async function attachFiles(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    // Allow picking the same file twice.
    input.value = ""
    for (const file of files) await composer.attach(file)
  }

  const canSend = () =>
    state().status !== "sending" && state().status !== "queued" && (state().text.trim().length > 0 || state().attachments.length > 0)

  return (
    <div class="composer" data-status={state().status}>
      <Show when={state().attachmentError}>
        <p class="error" role="alert">
          {state().attachmentError}
        </p>
      </Show>
      <Show when={state().error}>
        <p class="error" role="alert">
          {state().error}
        </p>
      </Show>
      <Show when={state().notice}>
        <p class="notice-inline" role="status">
          {state().notice}
        </p>
      </Show>
      <Show when={state().status === "sending"}>
        <p class="muted" role="status">
          Sending…
        </p>
      </Show>
      <Show when={state().status === "sent"}>
        <p class="muted" role="status">
          Sent — you can lock your phone.
        </p>
      </Show>
      <Show when={!state().draftSaved}>
        <p class="muted" role="status">
          The draft could not be saved on this device. Keep this screen open.
        </p>
      </Show>

      <Show when={state().attachments.length > 0}>
        <ul class="attachment-list">
          <For each={state().attachments}>
            {(attachment) => (
              <li class="attachment-chip">
                <span>{attachment.name}</span>
                <button
                  type="button"
                  class="attachment-remove"
                  aria-label={`Remove ${attachment.name}`}
                  onClick={() => composer.removeAttachment(attachment.id)}
                >
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <div class="composer-options">
        <label class="composer-select">
          <span>Model</span>
          <select value={modelValue(state())} onChange={(event) => pickModel(event.currentTarget.value)}>
            <option value="">Project default</option>
            <For each={state().providers}>
              {(provider) => (
                <optgroup label={provider.name}>
                  <For each={Object.keys(provider.models).sort()}>
                    {(modelID) => (
                      <option value={modelKey(provider.id, modelID)}>
                        {provider.models[modelID]?.name ?? modelID}
                      </option>
                    )}
                  </For>
                </optgroup>
              )}
            </For>
          </select>
        </label>
        <label class="composer-select">
          <span>Agent</span>
          <select value={state().agent ?? ""} onChange={(event) => composer.setAgent(event.currentTarget.value)}>
            <option value="">Project default</option>
            <For each={state().agents.filter((agent) => agent.mode !== "subagent" && !agent.hidden)}>
              {(agent) => <option value={agent.name}>{agent.displayName ?? agent.name}</option>}
            </For>
          </select>
        </label>
      </div>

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
        ref={textarea}
        class="prompt-input"
        rows={3}
        placeholder="Type a task, or hold the microphone and speak."
        aria-label="Prompt"
        value={state().text}
        onInput={(event) => {
          const value = event.currentTarget.value
          composer.setText(value)
          voice.setPrompt(value)
        }}
        onKeyDown={(event) => {
          // ⌘/Ctrl+Enter sends on a hardware keyboard; phones use the button.
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void send()
          }
        }}
      />

      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => void attachFiles(event)}
      />
      <input
        ref={fileInput}
        type="file"
        accept="image/*,text/plain"
        hidden
        onChange={(event) => void attachFiles(event)}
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
            void voice.start()
          }}
          onPointerUp={(event) => {
            event.currentTarget.releasePointerCapture?.(event.pointerId)
            void voice.stop()
          }}
          onPointerCancel={() => voice.cancel()}
          onBlur={() => {
            if (voiceState().status === "recording") void voice.stop()
          }}
          onKeyDown={(event) => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault()
              void voice.start()
            }
          }}
          onKeyUp={(event) => {
            if (event.key === " " || event.key === "Enter") void voice.stop()
          }}
        >
          {voiceState().status === "recording"
            ? "● Release to stop"
            : voiceState().status === "transcribing"
              ? "Transcribing…"
              : "🎙 Hold to talk"}
        </button>

        <button
          type="button"
          class="button button-secondary"
          disabled={state().status === "sending"}
          onClick={() => cameraInput?.click()}
        >
          Photo
        </button>
        <button
          type="button"
          class="button button-secondary"
          disabled={state().status === "sending"}
          onClick={() => fileInput?.click()}
        >
          Attach
        </button>

        <Show when={voiceState().status !== "idle"}>
          <button type="button" class="button button-secondary" onClick={() => voice.cancel()}>
            Cancel
          </button>
        </Show>

        <Show when={state().status === "queued"}>
          <button
            type="button"
            class="button button-primary"
            disabled={busySession()}
            onClick={() => void composer.flushQueued()}
          >
            {busySession() ? "Queued" : "Send now"}
          </button>
        </Show>

        <button
          type="button"
          class="button button-primary"
          disabled={!canSend()}
          onClick={() => void send()}
        >
          {state().status === "failed"
            ? "Retry"
            : state().status === "queued"
              ? "Queued"
              : state().status === "sending"
                ? "Sending…"
                : "Send"}
        </button>
      </div>
    </div>
  )
}

/** `/compose`: the first Send creates the session, then walks away. */
export default function ComposeView() {
  const { control, snapshot } = useControl()
  const navigate = useNavigate()

  onMount(() => {
    if (snapshot().directory) void control.refreshSessions()
  })

  return (
    <section class="screen compose-screen">
      <p class="eyebrow">New task</p>
      <h1>Type a task</h1>
      <p class="lede">Send it, lock the phone, and the answer arrives over the live stream.</p>
      <Show
        when={snapshot().directory}
        fallback={
          <div class="notice">
            <span>No workspace selected.</span>
            <A class="button" href="/">
              Choose a project
            </A>
          </div>
        }
      >
        <ComposerPanel
          onSent={(sessionID) => {
            void control.refreshSessions()
            navigate(`/sessions/${sessionID}`)
          }}
        />
      </Show>
    </section>
  )
}
