/**
 * One directly editable Settings row.
 *
 * Mirrors the interaction pattern of LanguageRow: the current value is visible
 * inline and a click edits it in place. Booleans toggle on click, selects show
 * their options inline, and text/number rows swap into a one-line input that
 * saves on Enter and cancels on Escape (handled by SettingsTab).
 */
import { For, Match, Show, Switch } from "solid-js"
import { InputRenderable, TextAttributes } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { formatFieldValue, type SettingsField } from "@/nocowboy/cli/cmd/tui/component/settings-config-model"

export function SettingsFieldRow(props: {
  field: SettingsField
  value: unknown
  locked?: boolean
  editing: boolean
  onStartEdit: () => void
  onCommit: (raw: string) => void
}) {
  const { theme } = useTheme()
  let input: InputRenderable | undefined

  const options = () =>
    props.field.allowDefault ? ["default", ...(props.field.options ?? [])] : (props.field.options ?? [])

  const selected = (option: string) =>
    option === "default" ? props.value === null || props.value === undefined : String(props.value) === option

  const initial = () => {
    const value = props.value
    if (value === null || value === undefined) return ""
    return String(value)
  }

  const placeholder = () => {
    if (props.field.kind === "number") {
      return props.field.nullable ? "number (empty = unset)" : "number"
    }
    return props.field.nullable ? "value (empty = unset)" : "value"
  }

  const focus = (value: InputRenderable) => {
    input = value
    queueMicrotask(() => {
      if (!value.isDestroyed) value.focus()
    })
  }

  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1}>
        <text fg={theme.textMuted} width={18} wrapMode="none">
          {props.field.label}
        </text>
        <Switch>
          <Match when={props.editing}>
            <input
              ref={focus}
              flexGrow={1}
              value={initial()}
              placeholder={placeholder()}
              focusedBackgroundColor={theme.backgroundPanel}
              focusedTextColor={theme.text}
              cursorColor={theme.primary}
              onSubmit={() => {
                if (input) props.onCommit(input.value)
              }}
            />
          </Match>
          <Match when={props.locked}>
            <text fg={theme.textMuted} wrapMode="word">
              [configured] — edit the config file to change
            </text>
          </Match>
          <Match when={props.field.kind === "boolean"}>
            <text
              fg={props.value === true ? theme.success : theme.textMuted}
              onMouseDown={() => props.onCommit(props.value === true ? "false" : "true")}
            >
              {props.value === true ? "[on]" : "[off]"}
            </text>
          </Match>
          <Match when={props.field.kind === "select"}>
            <box flexDirection="row" gap={1}>
              <For each={options()}>
                {(option) => (
                  <text
                    fg={selected(option) ? theme.accent : theme.textMuted}
                    attributes={selected(option) ? TextAttributes.BOLD : 0}
                    onMouseDown={() => props.onCommit(option)}
                  >
                    {selected(option) ? `[${option}]` : option}
                  </text>
                )}
              </For>
            </box>
          </Match>
          <Match when={true}>
            <text fg={theme.text} onMouseDown={props.onStartEdit} wrapMode="word">
              {formatFieldValue(props.field, props.value)}{" "}
              <span style={{ fg: theme.textMuted }}>✎</span>
            </text>
          </Match>
        </Switch>
      </box>
      <Show when={props.editing}>
        <text fg={theme.textMuted}>enter save · esc cancel</text>
      </Show>
    </box>
  )
}
