import { Show, createSignal, onMount } from "solid-js"
import { browserPushEnvironment, disablePush, enablePush, isPushEnabled } from "../pwa/push"
import { useControl } from "../state/context"

/** Enrolls/unenrolls this phone for approval pushes. */
export default function NotificationToggle() {
  const { control } = useControl()
  const env = browserPushEnvironment()
  const [enabled, setEnabled] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()

  onMount(() => {
    if (!env) return
    void isPushEnabled(env)
      .then(setEnabled)
      .catch(() => undefined)
  })

  async function toggle() {
    if (!env) return
    setBusy(true)
    setError(undefined)
    try {
      if (enabled()) {
        await disablePush({ api: control.api, env })
        setEnabled(false)
      } else {
        await enablePush({ api: control.api, env })
        setEnabled(true)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Push notification setup failed")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Show when={env}>
      <button
        type="button"
        class="button button-secondary notification-toggle"
        data-enabled={enabled()}
        disabled={busy()}
        aria-pressed={enabled()}
        title={error() ?? (enabled() ? "Disable approval notifications" : "Enable approval notifications")}
        onClick={() => void toggle()}
      >
        <span aria-hidden="true">{enabled() ? "🔔" : "🔕"}</span>
        <span>{enabled() ? "Notifications on" : "Notifications off"}</span>
      </button>
    </Show>
  )
}
