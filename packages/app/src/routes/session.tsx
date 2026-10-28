import { A, useParams } from "@solidjs/router"
import { For, Show, createMemo, onCleanup, onMount } from "solid-js"
import { Part } from "../components/session-parts"
import StatusPill from "../components/status-pill"
import { useControl } from "../state/context"

export default function SessionView() {
  const params = useParams<{ id: string }>()
  const { control, snapshot } = useControl()

  onMount(() => void control.openSession(params.id))
  onCleanup(() => control.closeSession())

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
    </section>
  )
}
