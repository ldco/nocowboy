/**
 * The token row: the live run status on the left and the statistics/control
 * hints on the right. One line by construction, so the footer never reflows
 * when a number changes width.
 */

import type { MouseEvent } from "@opentui/core"
import { Show, Switch, Match } from "solid-js"
import type { PromptUi } from "./ui"

export function PromptTokenRow(ctx: { ui: PromptUi }) {
  const {
    store,
    theme,
    kv,
    command,
    working,
    spinnerDef,
    runStatus,
    systemEsc,
    editorContextLabelState,
    editorFileLabelDisplay,
    usage,
    agentShortcut,
    paletteShortcut,
    t,
  } = ctx.ui

  return (
    <>
      {/* Token row: run status on the left, statistics and control hints on
            the right. System messages live in the row below, so this line never
            wraps and never changes height. */}
      <box width="100%" height={1} flexShrink={0} flexDirection="row" minWidth={0}>
        <Show when={working()}>
          <box flexShrink={0} flexDirection="row" gap={1} alignItems="center">
            <Show when={kv.get("animations_enabled", true)} fallback={<text fg={theme.textMuted}>[⋯]</text>}>
              <spinner color={spinnerDef().color} frames={spinnerDef().frames} interval={40} />
            </Show>
            <Show when={runStatus()}>
              {(label) => (
                <text flexShrink={0} fg={theme.textMuted}>
                  {label()}
                </text>
              )}
            </Show>
            <text
              flexShrink={0}
              fg={store.interrupt > 0 ? theme.primary : theme.text}
              onMouseUp={() => {
                // One implementation of the double-press state and the
                // bounded abort: the same command the keymap runs.
                command.run("session.interrupt")
              }}
            >
              esc <span style={{ fg: store.interrupt > 0 ? theme.primary : theme.textMuted }}>{systemEsc()}</span>
            </text>
          </box>
        </Show>
        <box flexGrow={1} />
        <box gap={2} flexDirection="row" flexShrink={0}>
          <Show when={editorContextLabelState() !== "none" ? editorFileLabelDisplay() : undefined}>
            {(file) => (
              <text fg={editorContextLabelState() === "pending" ? theme.secondary : theme.textMuted}>{file()}</text>
            )}
          </Show>
          <Switch>
            <Match when={store.mode === "normal"}>
              <Switch>
                <Match when={usage()}>
                  {(item) => (
                    <text fg={theme.textMuted} wrapMode="none">
                      {item().context}
                    </text>
                  )}
                </Match>
                <Match when={true}>
                  <text fg={theme.text}>
                    {agentShortcut()} <span style={{ fg: theme.textMuted }}>{t("status.agents")}</span>
                  </text>
                </Match>
              </Switch>
              <text
                selectable={false}
                fg={theme.text}
                onMouseDown={(e: MouseEvent) => {
                  e.preventDefault?.()
                  command.show()
                }}
              >
                {paletteShortcut()} <span style={{ fg: theme.textMuted }}>{t("dialog.commandsHint")}</span>
              </text>
            </Match>
            <Match when={store.mode === "shell"}>
              <text fg={theme.text}>
                esc <span style={{ fg: theme.textMuted }}>{t("session.exitShellMode")}</span>
              </text>
            </Match>
          </Switch>
        </box>
      </box>
    </>
  )
}
