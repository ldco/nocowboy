import { RGBA, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useDialog } from "@tui/ui/dialog"
import { useTheme } from "@tui/context/theme"
import { slashDisplay } from "@/nocowboy/cli/cmd/command-display"
import { Show, type JSX } from "solid-js"
import { t } from "@tui/context/i18n"

/** Short palette of theme colors the card needs; string | RGBA keeps headless tests dependency-free. */
export type CommandInfoTheme = {
  text: string | RGBA
  textMuted: string | RGBA
  accent: string | RGBA
  backgroundElement: string | RGBA
}

/**
 * The subset of `Command.Info` the card renders. The server resolves `template`
 * to a string over HTTP, but the field is typed `unknown` here so a not-yet
 * resolved template can never crash the TUI.
 */
export type CommandInfoData = {
  name: string
  description?: string
  when?: string
  agent?: string
  model?: string
  source?: "command" | "mcp" | "skill"
  template?: unknown
  hints?: string[]
}

const PREVIEW_LIMIT = 4000

function sourceLabel(source: CommandInfoData["source"]) {
  if (source === "skill") return "Skill"
  if (source === "mcp") return "MCP"
  return "Command"
}

function templatePreview(template: unknown) {
  if (typeof template !== "string") return undefined
  const normalized = template.replace(/\r\n/g, "\n").trim()
  if (normalized.length === 0) return undefined
  if (normalized.length <= PREVIEW_LIMIT) return normalized
  return `${normalized.slice(0, PREVIEW_LIMIT)}\n… truncated (${normalized.length - PREVIEW_LIMIT} more characters)`
}

function Field(props: { label: string; theme: CommandInfoTheme; children: JSX.Element }) {
  return (
    <box flexDirection="row" gap={1}>
      <box width={13} flexShrink={0}>
        <text fg={props.theme.textMuted}>{props.label}</text>
      </box>
      <box flexGrow={1} minWidth={0}>
        {props.children}
      </box>
    </box>
  )
}

/**
 * The dialog body. Kept free of dialog/theme contexts so it can be rendered
 * headlessly in tests; Esc and Enter are handled here because the card owns
 * them, not the surrounding dialog shell.
 */
export function CommandInfoView(props: {
  command: CommandInfoData
  theme: CommandInfoTheme
  onClose?: () => void
  onRun?: () => void
}) {
  const display = () => slashDisplay(props.command)
  const argumentsText = () => (props.command.hints?.length ? props.command.hints.join(", ") : "None")
  const description = () => props.command.description?.trim() || "No description provided."
  const when = () => props.command.when?.trim() || "Not specified."
  const preview = () => templatePreview(props.command.template)
  const previewFallback = () =>
    props.command.source === "mcp"
      ? "Prompt is resolved by the MCP server when it runs."
      : "No prompt template."

  useKeyboard((evt) => {
    if (evt.name === "escape") {
      evt.preventDefault()
      evt.stopPropagation()
      props.onClose?.()
      return
    }
    if (evt.name === "return" && props.onRun) {
      evt.preventDefault()
      evt.stopPropagation()
      props.onRun()
    }
  })

  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.text} attributes={TextAttributes.BOLD}>
          {display()}
        </text>
        <text fg={props.theme.textMuted} onMouseUp={() => props.onClose?.()}>
          esc
        </text>
      </box>

      <Field label={t("dialog.commandInfo.what")} theme={props.theme}>
        <text fg={props.theme.text} wrapMode="word">
          {description()}
        </text>
      </Field>
      <Field label={t("dialog.commandInfo.when")} theme={props.theme}>
        <text fg={props.theme.text} wrapMode="word">
          {when()}
        </text>
      </Field>
      <Field label={t("dialog.commandInfo.arguments")} theme={props.theme}>
        <text fg={props.theme.text} wrapMode="word">
          {argumentsText()}
        </text>
      </Field>
      <Field label={t("dialog.commandInfo.source")} theme={props.theme}>
        <text fg={props.theme.text} wrapMode="word">
          {sourceLabel(props.command.source)}
        </text>
      </Field>
      <Field label={t("dialog.commandInfo.agent")} theme={props.theme}>
        <text fg={props.theme.text} wrapMode="word">
          {props.command.agent ?? "default"}
        </text>
      </Field>
      <Field label={t("dialog.commandInfo.model")} theme={props.theme}>
        <text fg={props.theme.text} wrapMode="word">
          {props.command.model ?? "default"}
        </text>
      </Field>

      <box flexDirection="column" gap={0} paddingTop={1}>
        <text fg={props.theme.accent} attributes={TextAttributes.BOLD}>
          Prompt preview
        </text>
        <Show
          when={preview()}
          fallback={
            <text fg={props.theme.textMuted} wrapMode="word">
              {previewFallback()}
            </text>
          }
        >
          {(text) => (
            <scrollbox
              height={12}
              backgroundColor={props.theme.backgroundElement}
              scrollbarOptions={{ visible: true }}
              paddingLeft={1}
              paddingRight={1}
            >
              <text fg={props.theme.text} wrapMode="word">
                {text()}
              </text>
            </scrollbox>
          )}
        </Show>
      </box>

      <box flexDirection="row" gap={2}>
        <Show when={props.onRun} fallback={<text fg={props.theme.textMuted}>{t("footer.hintCloseCommandInfo")}</text>}>
          <text fg={props.theme.textMuted}>{t("dialog.enterRun")}</text>
          <text fg={props.theme.textMuted}>{t("footer.hintCloseCommandInfo")}</text>
        </Show>
      </box>
    </box>
  )
}

export function DialogCommandInfo(props: { command: CommandInfoData; onRun?: () => void }) {
  const dialog = useDialog()
  const { theme } = useTheme()
  dialog.setSize("large")

  return (
    <CommandInfoView
      command={props.command}
      theme={theme}
      onClose={() => dialog.clear()}
      onRun={
        props.onRun
          ? () => {
              dialog.clear()
              props.onRun?.()
            }
          : undefined
      }
    />
  )
}
