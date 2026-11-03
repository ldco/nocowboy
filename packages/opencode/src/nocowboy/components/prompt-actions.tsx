import { RGBA } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useCommandShortcut } from "@tui/keymap"
import { p } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { useActionItem } from "./action-hint"

const brand = RGBA.fromInts(0xff, 0x68, 0x00)

/** Clear the prompt. Part of every icon action's tooltip coverage. */
export function PromptResetButton(props: { onPress: () => void }) {
  const { theme } = useTheme()
  const shortcut = useCommandShortcut("prompt.clear")
  const action = useActionItem(() => ({
    hint: p("Clear the prompt"),
    shortcut: shortcut(),
    icon: icons.reset,
    run: props.onPress,
  }))

  return (
    <text
      fg={action.focused() ? theme.text : theme.textMuted}
      paddingLeft={1}
      paddingRight={1}
      onMouseOver={() => action.hover()}
      onMouseUp={() => props.onPress()}
    >
      {icons.reset}
    </text>
  )
}

/** Submit the prompt. The submit glyph keeps its brand colour. */
export function PromptSubmitButton(props: { onPress: () => void }) {
  const shortcut = useCommandShortcut("input.submit")
  const action = useActionItem(() => ({
    hint: p("Send the message"),
    shortcut: shortcut(),
    icon: icons.submit,
    run: props.onPress,
  }))

  return (
    <text
      fg={brand}
      paddingLeft={2}
      paddingRight={1}
      onMouseOver={() => action.hover()}
      onMouseUp={() => props.onPress()}
    >
      {icons.submit}
    </text>
  )
}
