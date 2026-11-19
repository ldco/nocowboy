/**
 * The stall cell of the system row: the watchdog countdown before an abort.
 * The server sends an English `message`; the phase is stable data, so the TUI
 * localizes from it instead of showing raw server text in a Russian UI.
 */

import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { PromptUi } from "./ui"

export function PromptStall(ctx: { ui: PromptUi }) {
  const { theme, status, systemTextWidth, t, Locale } = ctx.ui

  const stall = createMemo(() => {
    const s = status()
    if (s.type !== "busy") return
    return s.stall
  })
  const [remaining, setRemaining] = createSignal(0)
  const updateRemaining = () => {
    const st = stall()
    if (!st) return
    setRemaining(Math.max(0, Math.round((st.stalled_at + st.budget_ms - Date.now()) / 1000)))
  }
  onMount(() => {
    updateRemaining()
    const timer = setInterval(updateRemaining, 1000)
    onCleanup(() => clearInterval(timer))
  })
  const stallText = () => {
    const st = stall()
    if (!st) return ""
    // The server sends an English `message`; the phase is
    // stable data, so the TUI localizes from it instead of
    // showing raw server text in a Russian UI.
    const message = t(st.phase === "first-event" ? "status.stallFirstEvent" : "status.stallBetweenEvents")
    return `${message} — ${t("status.stallAborting", { seconds: remaining() })}`
  }
  return (
    <Show when={stall()}>
      <box flexGrow={1} flexShrink={1} minWidth={0}>
        <text width="100%" fg={theme.warning} wrapMode="none">
          {Locale.truncate(stallText(), systemTextWidth())}
        </text>
      </box>
    </Show>
  )
}
