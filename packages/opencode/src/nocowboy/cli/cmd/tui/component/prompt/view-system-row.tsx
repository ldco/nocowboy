/**
 * The permanent system row: stall, retry, exit hint, warp notice and the
 * workspace label. It always exists in a session, idle or busy, so a message
 * appearing cannot grow the footer and move the bottom edge.
 */

import type { BoxRenderable } from "@opentui/core"
import { Show, Switch, Match } from "solid-js"
import { Spinner } from "@tui/component/spinner"
import { PromptRetry } from "./view-retry"
import { PromptStall } from "./view-stall"
import type { PromptUi } from "./ui"

export function PromptSystemRow(ctx: { ui: PromptUi }) {
  const {
    store,
    theme,
    props,
    status,
    hasStall,
    systemRow,
    setSystemRow,
    setSystemRowWidth,
    systemLabel,
    systemTextWidth,
    warpNotice,
    workspaceLabel,
    workspaceCreating,
    workspaceCreatingDots,
    t,
    Locale,
  } = ctx.ui
  const promptProps = props

  return (
    <>
      {/* Permanent system row: the LAST line of the prompt chrome, directly
            under the prompt area (input, model line, token row). It holds stall
            and retry messages, workspace/warp notices and hints; the run status
            (spinner, «Думаю…»/«Работа…», ESC) lives on the token row above.
            In a session it always exists, idle or busy, so a message appearing
            or disappearing cannot grow the footer or move the bottom edge. On
            the home prompt (no session) there is no run status to show; the row
            appears only while a workspace is being created, instead of leaving
            a stray empty label under the input.
            The message cell takes the remaining width, truncates with «…» and
            never wraps, so the row is always exactly one line tall. */}
      <Show when={promptProps.sessionID !== undefined || workspaceCreating()}>
        <box
          ref={(r: BoxRenderable) => {
            setSystemRow(r)
            setSystemRowWidth(r.width)
          }}
          onSizeChange={() => {
            const row = systemRow()
            if (row) setSystemRowWidth(row.width)
          }}
          height={1}
          flexShrink={0}
          width="100%"
          minWidth={0}
          flexDirection="row"
          gap={1}
          paddingLeft={1}
        >
          <text flexShrink={0} fg={theme.textMuted}>
            {systemLabel()}
          </text>
          <box flexGrow={1} minWidth={0} height={1} flexDirection="row" gap={1}>
            <Switch>
              <Match when={status().type === "retry"}>
                <PromptRetry ui={ctx.ui} />
              </Match>
              {/* nocowboy_change start — provider stall countdown: silent
                  streams used to look like a frozen spinner, so the
                  watchdog abort felt random */}
              <Match when={hasStall()}>
                <PromptStall ui={ctx.ui} />
              </Match>
              {/* nocowboy_change end */}
              <Match when={store.exitPress > 0}>
                <text flexShrink={1} minWidth={0} fg={theme.primary} wrapMode="none">
                  {Locale.truncate(`ctrl+c ${t("status.againToExit")}`, systemTextWidth())}
                </text>
              </Match>
              <Match when={warpNotice()}>
                {(notice) => (
                  <text flexShrink={1} minWidth={0} fg={theme.accent} wrapMode="none">
                    {Locale.truncate(notice(), systemTextWidth())}
                  </text>
                )}
              </Match>
              <Match when={promptProps.hint}>
                <box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="row">
                  {promptProps.hint}
                </box>
              </Match>
              <Match when={workspaceLabel()}>
                {(workspace) => (
                  <box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="row" gap={1}>
                    <Show when={workspaceCreating()}>
                      <Spinner color={theme.accent} />
                    </Show>
                    <text
                      flexShrink={1}
                      minWidth={0}
                      fg={workspaceCreating() ? theme.accent : theme.text}
                      wrapMode="none"
                    >
                      {Locale.truncate(
                        (() => {
                          const item = workspace()
                          if (item.type === "new") {
                            if (workspaceCreating())
                              return (
                                t("status.workspaceCreating", { type: item.workspaceType }) +
                                ".".repeat(workspaceCreatingDots())
                              )
                            return `${t("status.workspace")} ${t("status.workspaceNew", { type: item.workspaceType })}`
                          }
                          return `${t("status.workspace")} ${item.workspaceName}`
                        })(),
                        systemTextWidth(),
                      )}
                    </text>
                  </box>
                )}
              </Match>
            </Switch>
          </box>
        </box>
      </Show>
    </>
  )
}
