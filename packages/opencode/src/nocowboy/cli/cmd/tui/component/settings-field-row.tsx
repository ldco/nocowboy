/**
 * One Settings row.
 *
 * Layout is a two-column grid: a fixed-width label column and a value/control
 * column. Long labels are truncated with an ellipsis instead of wrapping into
 * the value column, so permission names stay readable at narrow terminal
 * widths. Permission/select rows show only the current value; activating the
 * row (click or Enter) opens a proper selector, never an inline wall of text.
 */
import { Match, Show, Switch } from "solid-js"
import { InputRenderable, TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import {
  formatFieldValue,
  labelColumnWidth,
  modelAssignment,
  settingsModelEffective,
  truncateLabel,
  type SettingsField,
} from "@/nocowboy/cli/cmd/tui/component/settings-config-model"
import { icons } from "@/nocowboy/icons"

function optionLabel(value: string): string {
  if (value === "allow") return t("permission.allow")
  if (value === "ask") return t("common.ask")
  if (value === "deny") return t("common.deny")
  if (value === "default") return t("common.default")
  return value
}

export function SettingsFieldRow(props: {
  field: SettingsField
  /** Full config, used to resolve inherited model values. */
  config?: Record<string, unknown>
  /** Global config layer, used to attribute the effective model source. */
  globalConfig?: Record<string, unknown>
  value: unknown
  locked?: boolean
  focused?: boolean
  editing: boolean
  onFocus: () => void
  onStartEdit: () => void
  onCommit: (raw: string) => void
  onOpenSelector?: () => void
}) {
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()
  let input: InputRenderable | undefined

  // Settings lives in a fixed 42-cell sidebar; never budget for the full
  // terminal width, or the value column is pushed off-screen.
  const width = () => labelColumnWidth(Math.min(42, dimensions().width))
  const valueWidth = () => Math.max(8, 42 - width() - 4)
  const label = () => t(props.field.labelKey, props.field.labelParams)
  const description = () => (props.field.descriptionKey ? t(props.field.descriptionKey, props.field.labelParams) : undefined)

  const initial = () => {
    const value = props.value
    if (value === null || value === undefined) return ""
    return String(value)
  }

  const placeholder = () => {
    if (props.field.kind === "number") {
      return props.field.nullable ? t("settings.notSet") : t("settings.field.maxTokens")
    }
    return props.field.nullable ? t("settings.notSet") : t("settings.selectValue")
  }

  const focus = (value: InputRenderable) => {
    input = value
    queueMicrotask(() => {
      if (!value.isDestroyed) value.focus()
    })
  }

  const selectLabel = () => {
    const value = formatFieldValue(props.field, props.value)
    if (value === "default") return t("common.default")
    if (value === "not set") return t("settings.notSet")
    return optionLabel(value)
  }

  const modelLabel = () => {
    const config = props.config ?? {}
    const assignment = modelAssignment(config, props.field)
    if (assignment.explicit) return assignment.explicit
    if (props.field.key === "small_model") return t("settings.automaticSmall")
    if (assignment.isInherited) {
      return t("settings.inheritValue", { model: assignment.inherited! })
    }
    return t("settings.automaticFirst")
  }

  /** Effective model and source shown under a focused model row. */
  const effective = () =>
    settingsModelEffective({
      field: props.field,
      config: props.config ?? {},
      globalConfig: props.globalConfig ?? {},
    })

  const sourceLabel = (source: string) => {
    if (source === "global") return t("settings.sourceGlobal")
    if (source === "project") return t("settings.sourceProject")
    return t("settings.sourceDefault")
  }

  return (
    <box flexDirection="column">
      <box
        flexDirection="row"
        gap={1}
        onMouseDown={(event: any) => {
          event?.preventDefault?.()
          props.onFocus()
        }}
      >
        <text fg={props.focused ? theme.text : theme.textMuted} width={width()} wrapMode="none">
          {props.focused ? "› " : "  "}
          {truncateLabel(label(), width() - 2)}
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
            <text fg={theme.textMuted} wrapMode="none">
              {t("settings.configuredLocked")}
            </text>
          </Match>
          <Match when={props.field.kind === "boolean"}>
            <text
              fg={props.value === true ? theme.success : theme.textMuted}
              attributes={props.focused ? TextAttributes.BOLD : 0}
              onMouseDown={(event: any) => {
                event?.preventDefault?.()
                props.onFocus()
                props.onCommit(props.value === true ? "false" : "true")
              }}
            >
              {props.value === true ? `[${t("common.on")}]` : `[${t("common.off")}]`}
            </text>
          </Match>
          <Match when={props.field.kind === "select"}>
            <text
              fg={props.focused ? theme.accent : theme.text}
              attributes={props.focused ? TextAttributes.BOLD : 0}
              onMouseDown={(event: any) => {
                event?.preventDefault?.()
                props.onFocus()
                props.onOpenSelector?.()
              }}
            >
              [{selectLabel()} {icons.pointer}]
            </text>
          </Match>
          <Match when={props.field.kind === "model"}>
            <text
              fg={props.focused ? theme.accent : modelLabel() === t("settings.notSet") ? theme.textMuted : theme.text}
              attributes={props.focused ? TextAttributes.BOLD : 0}
              wrapMode="none"
              onMouseDown={(event: any) => {
                event?.preventDefault?.()
                props.onFocus()
                props.onOpenSelector?.()
              }}
            >
              [{truncateLabel(modelLabel(), valueWidth())} {icons.pointer}]
            </text>
          </Match>
          <Match when={props.field.kind === "agent"}>
            <text
              fg={props.focused ? theme.accent : theme.text}
              attributes={props.focused ? TextAttributes.BOLD : 0}
              wrapMode="none"
              onMouseDown={(event: any) => {
                event?.preventDefault?.()
                props.onFocus()
                props.onOpenSelector?.()
              }}
            >
              [{truncateLabel(typeof props.value === "string" && props.value ? props.value : t("settings.automaticFirst"), valueWidth())} {icons.pointer}]
            </text>
          </Match>
          <Match when={true}>
            <text
              fg={props.focused ? theme.accent : theme.text}
              attributes={props.focused ? TextAttributes.BOLD : 0}
              wrapMode="none"
              onMouseDown={(event: any) => {
                event?.preventDefault?.()
                props.onFocus()
                props.onStartEdit()
              }}
            >
              {truncateLabel(
                formatFieldValue(props.field, props.value) === "not set"
                  ? t("settings.notSet")
                  : formatFieldValue(props.field, props.value),
                valueWidth() - 2,
              )}{" "}
              <span style={{ fg: theme.textMuted }}>{icons.edit}</span>
            </text>
          </Match>
        </Switch>
      </box>
      <Show when={props.focused && (description() || props.editing)}>
        <text fg={theme.textMuted} wrapMode="word" paddingLeft={2}>
          {props.editing ? `${t("settings.enterSave")} · ${t("settings.escapeCancel")}` : description()}
        </text>
      </Show>
      <Show when={props.focused ? effective() : undefined} keyed>
        {(resolution) => (
          <text fg={theme.textMuted} wrapMode="word" paddingLeft={2}>
            {t("settings.effectiveModel", {
              model: resolution.providerID + "/" + resolution.modelID,
              source: sourceLabel(resolution.source),
            })}
          </text>
        )}
      </Show>
    </box>
  )
}

export { optionLabel }
