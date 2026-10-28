import { A } from "@solidjs/router"
import { For, Show, onMount } from "solid-js"
import StatusPill from "../components/status-pill"
import { useControl } from "../state/context"

function money(value: number) {
  if (!value) return "$0.00"
  return `$${value.toFixed(value < 0.01 ? 4 : 2)}`
}

export default function Sessions() {
  const { control, snapshot } = useControl()

  onMount(() => {
    if (!snapshot().directory) return
    control.connect()
    void control.refreshSessions()
  })

  return (
    <section class="screen">
      <p class="eyebrow">Step 2 of 3</p>
      <h1>Sessions</h1>

      <Show when={snapshot().wake.available}>
        <div class="notice wake-notice">
          <span>Control server unreachable</span>
          <button
            type="button"
            class="button"
            disabled={snapshot().wake.phase === "sending" || snapshot().wake.retryAfterSeconds > 0}
            onClick={() => void control.wakeWorkstation()}
          >
            {snapshot().wake.phase === "sending"
              ? "Waking…"
              : snapshot().wake.retryAfterSeconds > 0
                ? `Wake workstation (${snapshot().wake.retryAfterSeconds}s)`
                : "Wake workstation"}
          </button>
        </div>
        <Show when={snapshot().wake.error}>
          <p class="error" role="alert">
            {snapshot().wake.error}
          </p>
        </Show>
      </Show>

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
        <p class="lede path-line">
          <code>{snapshot().directory}</code>
        </p>

        <div class="screen-toolbar">
          <span class="stream-state" data-live={snapshot().streaming}>
            <span class="status-dot" aria-hidden="true" />
            {snapshot().reconnecting ? "Reconnecting…" : snapshot().streaming ? "Live" : "Offline"}
          </span>
          <A class="button button-primary" href="/compose">
            New task
          </A>
          <A class="button button-secondary" href="/">
            Change project
          </A>
        </div>

        <Show when={snapshot().error}>
          <p class="error" role="alert">{snapshot().error}</p>
        </Show>

        <Show when={!snapshot().sessionsLoaded}>
          <p class="muted">Loading sessions…</p>
        </Show>

        <Show when={snapshot().sessionsLoaded && snapshot().sessions.length === 0}>
          <p class="muted">This project has no sessions yet.</p>
        </Show>

        <ul class="session-list">
          <For each={snapshot().sessions}>
            {(session) => (
              <li class="session-card">
                <A class="session-link" href={`/sessions/${session.id}`}>
                  <span class="session-title">{session.title}</span>
                  <span class="session-meta">
                    <StatusPill status={session.status} />
                    <span>{session.model ?? "no model"}</span>
                    <span>{money(session.cost)}</span>
                  </span>
                  <Show when={session.pendingApprovals > 0}>
                    <span class="approval-badge">
                      {session.pendingApprovals} {session.pendingApprovals === 1 ? "approval" : "approvals"}
                    </span>
                  </Show>
                </A>
                <Show when={session.status.type === "busy" || session.status.type === "retry"}>
                  <button
                    type="button"
                    class="button button-danger session-stop"
                    onClick={() => control.abortSession(session.id).catch(() => undefined)}
                  >
                    Stop
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>

        <A class="button button-secondary back-link" href="/">
          ← Projects
        </A>
      </Show>
    </section>
  )
}
