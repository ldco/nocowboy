/**
 * Editor screen — read-only file view with line numbers.
 *
 * The latest file is owned by `WorkbenchProvider`, so switching to Chat and back
 * re-renders the same file and restores the scroll offset. Nothing here writes to
 * the conversation.
 */
import { createEffect, createMemo, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { useScreen } from "@/nocowboy/components/nocowboy-bars"
import { useWorkbench } from "@/nocowboy/components/workbench"

/** Rendering tens of thousands of rows would freeze the event loop. */
const MAX_LINES = 5_000

export function EditorScreen() {
  const { theme } = useTheme()
  const screen = useScreen()
  const workbench = useWorkbench()

  let scroll: { scrollTop?: number; scrollTo?: (top: number) => void } | undefined

  const lines = createMemo(() => {
    const file = workbench.file()
    if (!file || file.type !== "text") return [] as string[]
    return file.content.split("\n").slice(0, MAX_LINES)
  })
  const gutter = createMemo(() => String(Math.max(lines().length, 1)).length)
  const numbered = createMemo(() =>
    lines()
      .map((line, index) => `${String(index + 1).padStart(gutter())}  ${line}`)
      .join("\n"),
  )
  const truncated = createMemo(() => {
    const file = workbench.file()
    return file !== undefined && file.lines > MAX_LINES
  })

  onCleanup(() => workbench.setScrollTop(scroll?.scrollTop ?? 0))

  // A scrollTo issued before the content is laid out is clamped back to zero,
  // so retry briefly until the scrollbox actually reports the target offset.
  createEffect(() => {
    const content = numbered()
    if (!content) return
    const top = workbench.scrollTop()
    if (top <= 0) return
    let attempts = 0
    const timer = setInterval(() => {
      if (!scroll) return
      if (scroll.scrollTop !== undefined && Math.abs(scroll.scrollTop - top) <= 1) {
        clearInterval(timer)
        return
      }
      scroll.scrollTo?.(top)
      if (++attempts >= 50) clearInterval(timer)
    }, 10)
    onCleanup(() => clearInterval(timer))
  })

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" justifyContent="space-between" alignItems="center" flexShrink={0}>
        <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none">
          {t("editor.title")}
        </text>
        <box flexDirection="row" gap={2} alignItems="center" flexShrink={0}>
          <Show when={workbench.file()}>
            <text fg={theme.textMuted} wrapMode="none">
              {t("editor.lines", { count: workbench.file()!.lines })}
            </text>
          </Show>
          <text
            fg={theme.accent}
            wrapMode="none"
            onMouseDown={(event: { preventDefault?: () => void }) => {
              event?.preventDefault?.()
              screen.setScreen("chat")
            }}
          >
            [{`${"←"} ${t("editor.backToChat")}`}]
          </text>
        </box>
      </box>

      <Show when={workbench.path()}>
        <text fg={theme.textMuted} wrapMode="none" flexShrink={0}>
          {workbench.path()}
        </text>
      </Show>

      <Show when={workbench.loading()}>
        <text fg={theme.textMuted}>{t("editor.loading")}</text>
      </Show>

      <Show when={!workbench.loading() && workbench.error()}>
        <text fg={theme.error} wrapMode="word">
          {t("editor.fileNotFound")}: {workbench.error()}
        </text>
      </Show>

      <Show when={!workbench.loading() && !workbench.error() && !workbench.path()}>
        <text fg={theme.textMuted}>{t("editor.noFile")}</text>
      </Show>

      <Show when={!workbench.loading() && !workbench.error() && workbench.file()?.type === "binary"}>
        <text fg={theme.textMuted} wrapMode="word">
          {t("editor.binaryFile")}
        </text>
      </Show>

      <Show when={!workbench.loading() && !workbench.error() && workbench.file()?.type === "text"}>
        <scrollbox
          ref={(ref: typeof scroll) => {
            // Solid calls the ref with null on unmount; keep the last live
            // scrollbox so onCleanup can still read the offset.
            if (ref) scroll = ref
          }}
          flexGrow={1}
          minHeight={0}
          paddingRight={1}
        >
          <text fg={theme.text} wrapMode="none" selectable>
            {numbered()}
          </text>
        </scrollbox>
        <Show when={truncated()}>
          <text fg={theme.textMuted} flexShrink={0}>
            {t("editor.truncated", { count: MAX_LINES })}
          </text>
        </Show>
      </Show>
    </box>
  )
}
