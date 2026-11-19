/**
 * One assistant message: it walks the parts through the rendering table and
 * closes with the model line, the subagent hint and the error block.
 */

import { For, Match, Show, Switch, createMemo } from "solid-js"
import { Dynamic } from "solid-js/web"
import { SplitBorder } from "@tui/component/border"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { useLocal } from "@tui/context/local"
import { t } from "@tui/context/i18n"
import { Locale } from "@/util/locale"
import { ErrorBlock } from "@/nocowboy/components/error-display"
import * as Model from "@tui/util/model"
import { useCommandShortcut } from "@tui/keymap"
import type { AssistantMessage as AssistantMessageInfo, Part } from "@nocowboy/sdk/v2"
import { use } from "../context"
import { ToolPart as ToolPartView } from "../tools"
import { ReasoningPart } from "./reasoning"
import { TextPart } from "./text"

export function AssistantMessage(props: { message: AssistantMessageInfo; parts: Part[]; last: boolean }) {
  const ctx = use()
  const local = useLocal()
  const { theme } = useTheme()
  const sync = useSync()
  const messages = createMemo(() => sync.data.message[props.message.sessionID] ?? [])
  const model = createMemo(() => Model.name(ctx.providers(), props.message.providerID, props.message.modelID))

  const final = createMemo(() => {
    return props.message.finish && !["tool-calls", "unknown"].includes(props.message.finish)
  })

  const duration = createMemo(() => {
    if (!final()) return 0
    if (!("completed" in props.message.time && props.message.time.completed)) return 0
    const user = messages().find((x) => x.role === "user" && x.id === props.message.parentID)
    if (!user || !user.time) return 0
    return props.message.time.completed - user.time.created
  })

  const childShortcut = useCommandShortcut("session.child.first")

  return (
    <>
      <For each={props.parts}>
        {(part, index) => {
          const component = createMemo(() => PART_MAPPING[part.type as keyof typeof PART_MAPPING])
          return (
            <Show when={component()}>
              <Dynamic
                last={index() === props.parts.length - 1}
                component={component()}
                part={part as any}
                message={props.message}
              />
            </Show>
          )
        }}
      </For>
      <Show when={props.parts.some((x) => x.type === "tool" && x.tool === "task")}>
        <box paddingTop={1} paddingLeft={3}>
          <text fg={theme.text}>
            {childShortcut()}
            <span style={{ fg: theme.textMuted }}> {t("status.viewSubagents")}</span>
          </text>
        </box>
      </Show>
      <Show when={props.message.error && props.message.error.name !== "MessageAbortedError"}>
        {/* nocowboy_change start - Kilo-specific error display */}
        <ErrorBlock
          error={props.message.error!}
          fallback={
            <box
              border={["left"]}
              paddingTop={1}
              paddingBottom={1}
              paddingLeft={2}
              marginTop={1}
              backgroundColor={theme.backgroundPanel}
              customBorderChars={SplitBorder.customBorderChars}
              borderColor={theme.error}
            >
              <text fg={theme.textMuted}>{String(props.message.error?.data?.message ?? "")}</text>
            </box>
          }
        />
      </Show>
      <Switch>
        <Match when={props.last || final() || props.message.error?.name === "MessageAbortedError"}>
          <box paddingLeft={3}>
            <text marginTop={1}>
              <span
                style={{
                  fg:
                    props.message.error?.name === "MessageAbortedError"
                      ? theme.textMuted
                      : local.agent.color(props.message.agent),
                }}
              >
                ▣{" "}
              </span>{" "}
              <span style={{ fg: theme.text }}>{Locale.titlecase(props.message.mode)}</span>
              <span style={{ fg: theme.textMuted }}> · {model()}</span>
              <Show when={duration()}>
                <span style={{ fg: theme.textMuted }}> · {Locale.duration(duration())}</span>
              </Show>
              <Show when={props.message.error?.name === "MessageAbortedError"}>
                <span style={{ fg: theme.textMuted }}>{t("status.interrupted")}</span>
              </Show>
            </text>
          </box>
        </Match>
      </Switch>
    </>
  )
}

const PART_MAPPING = {
  text: TextPart,
  tool: ToolPartView,
  reasoning: ReasoningPart,
}
