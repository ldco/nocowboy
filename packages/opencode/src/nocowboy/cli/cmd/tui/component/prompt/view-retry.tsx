/**
 * The retry cell of the system row: the provider's retry message with a live
 * countdown, truncated with «…» and expandable by click.
 */

import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { DialogAlert } from "@tui/ui/dialog-alert"
import type { PromptUi } from "./ui"

export function PromptRetry(ctx: { ui: PromptUi }) {
  const { theme, dialog, status, systemTextWidth, formatDuration, t, Locale } = ctx.ui

  const retry = createMemo(() => {
    const s = status()
    if (s.type !== "retry") return
    return s
  })
  const message = createMemo(() => {
    const r = retry()
    if (!r) return
    if (r.message.includes("exceeded your current quota") && r.message.includes("gemini")) return t("status.geminiBusy")
    if (r.message.length > 80) return Locale.truncate(r.message, 80)
    return r.message
  })
  const isTruncated = createMemo(() => {
    const r = retry()
    if (!r) return false
    return r.message.length > 120
  })
  const [seconds, setSeconds] = createSignal(0)
  onMount(() => {
    const timer = setInterval(() => {
      const next = retry()?.next
      if (next) setSeconds(Math.round((next - Date.now()) / 1000))
    }, 1000)

    onCleanup(() => {
      clearInterval(timer)
    })
  })
  const handleMessageClick = () => {
    const r = retry()
    if (!r) return
    if (isTruncated()) {
      void DialogAlert.show(dialog, t("status.retryErrorTitle"), r.message)
    }
  }

  const retryText = () => {
    const r = retry()
    if (!r) return ""
    const baseMessage = message()
    const truncatedHint = isTruncated() ? t("status.retryClickExpand") : ""
    const duration = formatDuration(seconds())
    const retryInfo = ` [${duration ? t("status.retryIn", { duration }) : ""}${t("status.retryAttempt", { attempt: r.attempt })}]`
    return baseMessage + truncatedHint + retryInfo
  }

  return (
    <Show when={retry()}>
      <box flexGrow={1} flexShrink={1} minWidth={0} onMouseUp={handleMessageClick}>
        <text width="100%" fg={theme.error} wrapMode="none">
          {Locale.truncate(retryText(), systemTextWidth())}
        </text>
      </box>
    </Show>
  )
}
