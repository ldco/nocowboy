/**
 * Reasoning block: collapsed to one animated line while streaming, expandable
 * into the full markdown once the server closes it.
 */

import { Match, Show, Switch, createMemo, createSignal } from "solid-js"
import { SplitBorder } from "@tui/component/border"
import { Spinner } from "@tui/component/spinner"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { Locale } from "@/util/locale"
import { reasoningTitle } from "@tui/context/thinking"
import type { AssistantMessage, ReasoningPart as ReasoningPartInfo } from "@nocowboy/sdk/v2"
import { use } from "../context"

export function ReasoningPart(props: { last: boolean; part: ReasoningPartInfo; message: AssistantMessage }) {
  const { theme, subtleSyntax } = useTheme()
  const ctx = use()
  // Collapsed by default in hide mode: a single line throughout, so the
  // layout never shifts. Click to open the full markdown block, click to close.
  const [expanded, setExpanded] = createSignal(false)

  const content = createMemo(() => {
    // OpenRouter encrypts some reasoning blocks; drop the placeholder.
    return props.part.text.replace("[REDACTED]", "").trim()
  })
  // Reasoning is finalized when the server sets `time.end` (see processor.ts).
  // Flips independently of the parent message completing.
  const isDone = createMemo(() => props.part.time.end !== undefined)
  const inMinimal = createMemo(() => ctx.thinkingMode() === "hide")
  const duration = createMemo(() => {
    const end = props.part.time.end
    return end === undefined ? 0 : Math.max(0, end - props.part.time.start)
  })
  // OpenAI / Copilot / opencode-via-OpenAI emit `**Title**\n\n<body>` summary
  // blocks. Surface the title both while streaming and after settling so the
  // collapsed line carries real signal, not just a duration.
  const title = createMemo(() => reasoningTitle(content()))

  const toggle = () => {
    if (!inMinimal()) return
    setExpanded((prev) => !prev)
  }

  return (
    <Show when={content()}>
      <Switch>
        <Match when={!inMinimal() || expanded()}>
          <ReasoningBody
            id={props.part.id}
            content={content()}
            conceal={ctx.conceal()}
            minimal={inMinimal()}
            done={isDone()}
            onToggle={toggle}
          />
        </Match>
        <Match when={isDone()}>
          <ReasoningSettled id={props.part.id} title={title()} duration={duration()} onToggle={toggle} />
        </Match>
        <Match when={true}>
          <ReasoningStreaming id={props.part.id} title={title()} onToggle={toggle} />
        </Match>
      </Switch>
    </Show>
  )
}

function ReasoningBody(props: {
  id: string
  content: string
  conceal: boolean
  minimal: boolean
  done: boolean
  onToggle: () => void
}) {
  const { theme, subtleSyntax } = useTheme()
  // Full markdown block: `show` mode, or `hide` after the user opens it.
  return (
    <box
      id={"text-" + props.id}
      paddingLeft={2}
      marginTop={1}
      flexDirection="column"
      border={["left"]}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.backgroundElement}
      onMouseUp={props.onToggle}
    >
      <code
        filetype="markdown"
        drawUnstyledText={false}
        streaming={true}
        syntaxStyle={subtleSyntax()}
        content={
          (props.minimal ? icons.foldOpen + " " : "") + (props.done ? "_Thought:_ " : "_Thinking:_ ") + props.content
        }
        conceal={props.conceal}
        fg={theme.textMuted}
      />
    </box>
  )
}

function ReasoningSettled(props: { id: string; title: string | null | undefined; duration: number; onToggle: () => void }) {
  const { theme } = useTheme()
  // Settled: ▶ at the start as the click-to-expand cue.
  return (
    <box id={"text-" + props.id} paddingLeft={3} marginTop={1} flexShrink={0} onMouseUp={props.onToggle}>
      <text fg={theme.textMuted} wrapMode="none">
        {icons.foldClosed +
          " " +
          (props.title
            ? t("session.thoughtPrefix") + props.title + " · " + Locale.duration(props.duration)
            : t("session.thoughtFor") + Locale.duration(props.duration))}
      </text>
    </box>
  )
}

function ReasoningStreaming(props: { id: string; title: string | null | undefined; onToggle: () => void }) {
  const { theme } = useTheme()
  // Streaming: leading animated spinner, no disclosure arrow yet — it snaps in
  // once reasoning settles, signalling "done, click to expand".
  return (
    <box id={"text-" + props.id} paddingLeft={3} marginTop={1} flexShrink={0} onMouseUp={props.onToggle}>
      <Spinner color={theme.textMuted}>
        {props.title ? t("session.thinkingPrefix") + props.title : t("session.thinkingLabel")}
      </Spinner>
    </box>
  )
}
