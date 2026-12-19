/** @jsxImportSource @opentui/solid */
import { Show, type Accessor } from "solid-js"
import type { RunFooterTheme } from "./theme"

export function QuestionConfirmTab(props: {
  confirm: Accessor<boolean>
  disabled: Accessor<boolean>
  theme: RunFooterTheme
  onSelect: () => void
}) {
  return (
    <box
      id="run-direct-footer-question-tab-confirm"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={props.confirm() ? props.theme.highlight : props.theme.surface}
      onMouseUp={() => {
        if (!props.disabled()) props.onSelect()
      }}
    >
      <text fg={props.confirm() ? props.theme.surface : props.theme.muted}>Confirm</text>
    </box>
  )
}

export function QuestionActions(props: {
  narrow: Accessor<boolean>
  disabled: Accessor<boolean>
  editing: Accessor<boolean>
  single: Accessor<boolean>
  confirm: Accessor<boolean>
  verb: Accessor<string>
  theme: RunFooterTheme
}) {
  return (
    <box
      id="run-direct-footer-question-actions"
      flexDirection={props.narrow() ? "column" : "row"}
      flexShrink={0}
      gap={1}
      paddingLeft={2}
      paddingRight={3}
      paddingBottom={1}
      justifyContent={props.narrow() ? "flex-start" : "space-between"}
      alignItems={props.narrow() ? "flex-start" : "center"}
    >
      <Show
        when={!props.disabled()}
        fallback={
          <text fg={props.theme.muted} wrapMode="word">
            Waiting for question event...
          </text>
        }
      >
        <box
          flexDirection={props.narrow() ? "column" : "row"}
          gap={props.narrow() ? 1 : 2}
          flexShrink={0}
          width={props.narrow() ? "100%" : undefined}
        >
          <Show
            when={!props.editing()}
            fallback={
              <>
                <text fg={props.theme.text}>
                  enter <span style={{ fg: props.theme.muted }}>save</span>
                </text>
                <text fg={props.theme.text}>
                  esc <span style={{ fg: props.theme.muted }}>cancel</span>
                </text>
              </>
            }
          >
            <Show when={!props.single()}>
              <text fg={props.theme.text}>
                {"⇆"} <span style={{ fg: props.theme.muted }}>tab</span>
              </text>
            </Show>
            <Show when={!props.confirm()}>
              <text fg={props.theme.text}>
                {"↑↓"} <span style={{ fg: props.theme.muted }}>select</span>
              </text>
            </Show>
            <text fg={props.theme.text}>
              enter <span style={{ fg: props.theme.muted }}>{props.verb()}</span>
            </text>
            <text fg={props.theme.text}>
              esc <span style={{ fg: props.theme.muted }}>dismiss</span>
            </text>
          </Show>
        </box>
      </Show>
    </box>
  )
}
