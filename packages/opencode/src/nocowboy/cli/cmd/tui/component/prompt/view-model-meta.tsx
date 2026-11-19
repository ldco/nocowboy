/**
 * The model line of the prompt: agent, model, provider and variant.
 *
 * Owned by `Prompt` as a separate block so the input chrome stays readable and
 * every extracted file holds one visual row with its handlers.
 */

import { Show } from "solid-js"
import { DialogAgent } from "@/nocowboy/cli/cmd/tui/component/dialog-agent"
import { DialogModel } from "@/nocowboy/cli/cmd/tui/component/dialog-model"
import { DialogVariant } from "@/nocowboy/cli/cmd/tui/component/dialog-variant"
import type { PromptUi } from "./ui"

export function PromptModelMeta(ctx: { ui: PromptUi }) {
  const {
    store,
    theme,
    dialog,
    local,
    leader,
    displayAgent,
    highlight,
    agentMetaAlpha,
    modelMetaAlpha,
    variantMetaAlpha,
    showVariant,
    currentProviderLabel,
    hasRightContent,
    fadeColor,
    t,
    Locale,
  } = ctx.ui
  const props = ctx.ui.props

  return (
    <box flexDirection="row" flexShrink={0} paddingTop={1} gap={1} justifyContent="space-between">
      <box flexDirection="row" gap={1}>
        <Show when={displayAgent()} fallback={<box height={1} />}>
          {(agent) => (
            <>
              <text
                fg={fadeColor(highlight(), agentMetaAlpha())}
                onMouseUp={(e: any) => {
                  e?.preventDefault?.()
                  dialog.replace(() => <DialogAgent />)
                }}
              >
                {store.mode === "shell"
                  ? t("status.shell")
                  : (agent().displayName ?? Locale.titlecase(agent().name ?? ""))}{" "}
              </text>
              <Show when={store.mode === "normal"}>
                <box flexDirection="row" gap={1}>
                  <text fg={fadeColor(theme.textMuted, modelMetaAlpha())}>·</text>
                  <text
                    flexShrink={0}
                    fg={fadeColor(leader() ? theme.textMuted : theme.text, modelMetaAlpha())}
                    onMouseUp={(e: any) => {
                      e?.preventDefault?.()
                      dialog.replace(() => <DialogModel />)
                    }}
                  >
                    {local.model.parsed().model}
                  </text>
                  <text fg={fadeColor(theme.textMuted, modelMetaAlpha())}>{currentProviderLabel()}</text>
                  {/* ⚙ agents button removed — model selection is done via model name */}
                  <Show when={showVariant()}>
                    <text fg={fadeColor(theme.textMuted, variantMetaAlpha())}>·</text>
                    <text
                      onMouseUp={(e: any) => {
                        e?.preventDefault?.()
                        dialog.replace(() => <DialogVariant />)
                      }}
                    >
                      <span style={{ fg: fadeColor(theme.accent, variantMetaAlpha()), bold: true }}>
                        {local.model.variant.current()}
                      </span>
                    </text>
                  </Show>
                </box>
              </Show>
            </>
          )}
        </Show>
      </box>
      <Show when={hasRightContent()}>
        <box flexDirection="row" gap={1} alignItems="center">
          {props.right}
        </box>
      </Show>
    </box>
  )
}
