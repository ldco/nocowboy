/**
 * The user's own prompt bubble: text, attached files and the compacted-history
 * row that replaces bodies dropped by the client retention window.
 */

import { For, Show, createMemo, createSignal } from "solid-js"
import { RGBA } from "@opentui/core"
import { SplitBorder } from "@tui/component/border"
import { selectedForeground, useTheme } from "@tui/context/theme"
import { useLocal } from "@tui/context/local"
import { t } from "@tui/context/i18n"
import { Locale } from "@/util/locale"
import type { Message, Part, UserMessage as UserMessageInfo } from "@nocowboy/sdk/v2"
import { use } from "../context"

const MIME_BADGE: Record<string, string> = {
  "text/plain": "txt",
  "image/png": "img",
  "image/jpeg": "img",
  "image/gif": "img",
  "image/webp": "img",
  "application/pdf": "pdf",
  "application/x-directory": "dir",
}

export function TrimmedHistoryRow(props: { message: Message; onLoad: () => void }) {
  const { theme } = useTheme()
  return (
    <box paddingLeft={3} paddingRight={3} onMouseDown={() => props.onLoad()}>
      <text fg={theme.textMuted}>
        {t("session.historyTrimmed")}
        {" · "}
        <span style={{ fg: theme.primary }}>{t("session.historyLoad")}</span>
      </text>
    </box>
  )
}

export function UserMessage(props: {
  message: UserMessageInfo
  parts: Part[]
  onMouseUp: () => void
  index: number
  pending?: string
  onAction?: () => void
  collapsedNext?: boolean
  onForceSend?: () => void
}) {
  const ctx = use()
  const local = useLocal()
  const text = createMemo(() => {
    const texts = props.parts
      .map((x) => {
        if (x.type === "text" && !x.synthetic) {
          return x.text
        }
        return null
      })
      .filter(Boolean)
    return texts.join("\n\n")
  })
  const files = createMemo(() => props.parts.flatMap((x) => (x.type === "file" ? [x] : [])))
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const queued = createMemo(() => props.pending && props.message.id > props.pending)
  const color = createMemo(() => {
    const agent = local.agent.color(props.message.agent)
    if (props.collapsedNext === true) return theme.backgroundPanel
    if (props.collapsedNext === false) return RGBA.fromInts(0xff, 0x68, 0x00)
    return agent
  })
  const queuedFg = createMemo(() => selectedForeground(theme, color()))
  const metadataVisible = createMemo(() => queued() || ctx.showTimestamps())

  const compaction = createMemo(() => props.parts.find((x) => x.type === "compaction"))

  return (
    <>
      <Show when={text()}>
        <box
          id={props.message.id}
          border={["left"]}
          borderColor={color()}
          customBorderChars={SplitBorder.customBorderChars}
          marginTop={props.index === 0 ? 0 : 1}
        >
          <box
            onMouseOver={() => {
              setHover(true)
            }}
            onMouseOut={() => {
              setHover(false)
            }}
            flexDirection="row"
            onMouseUp={props.onMouseUp}
            paddingTop={1}
            paddingBottom={1}
            paddingLeft={2}
            backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
            flexShrink={0}
          >
            <text onMouseUp={() => props.onAction?.()} paddingRight={1} fg={theme.textMuted}>
              ⋮
            </text>
            <text fg={theme.text}>{text()}</text>
            <Show when={files().length}>
              <box flexDirection="row" paddingBottom={metadataVisible() ? 1 : 0} paddingTop={1} gap={1} flexWrap="wrap">
                <For each={files()}>
                  {(file) => {
                    const bg = createMemo(() => {
                      if (file.mime.startsWith("image/")) return theme.accent
                      if (file.mime === "application/pdf") return theme.primary
                      return theme.secondary
                    })
                    return (
                      <text fg={theme.text}>
                        <span style={{ bg: bg(), fg: theme.background }}> {MIME_BADGE[file.mime] ?? file.mime} </span>
                        <span style={{ bg: theme.backgroundElement, fg: theme.textMuted }}> {file.filename} </span>
                      </text>
                    )
                  }}
                </For>
              </box>
            </Show>
            <Show
              when={queued()}
              fallback={
                <Show when={ctx.showTimestamps()}>
                  <text fg={theme.textMuted}>
                    <span style={{ fg: theme.textMuted }}>
                      {Locale.todayTimeOrDateTime(props.message.time.created)}
                    </span>
                  </text>
                </Show>
              }
            >
              <text fg={theme.textMuted} onMouseUp={props.onForceSend}>
                <span style={{ bg: color(), fg: queuedFg(), bold: true }}> {t("status.queued")} </span>
                <span style={{ fg: theme.textMuted }}> {t("status.force")}</span>
              </text>
            </Show>
          </box>
        </box>
      </Show>
      <Show when={compaction()}>
        <box
          marginTop={1}
          border={["top"]}
          title=" Compaction "
          titleAlignment="center"
          borderColor={theme.borderActive}
        />
      </Show>
    </>
  )
}
