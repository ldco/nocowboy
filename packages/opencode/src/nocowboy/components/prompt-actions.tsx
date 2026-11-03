import { RGBA } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useCommandShortcut } from "@tui/keymap"
import { p } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { HoverTip } from "./hover-tip"

const brand = RGBA.fromInts(0xff, 0x68, 0x00)

/** Clear the prompt. */
export function PromptResetButton(props: { onPress: () => void }) {
  const { theme } = useTheme()
  const shortcut = useCommandShortcut("prompt.clear")

  return (
    <HoverTip hint={p("Clear the prompt")} shortcut={shortcut()} onPress={props.onPress}>
      <text fg={theme.textMuted} paddingLeft={1} paddingRight={1}>
        {icons.reset}
      </text>
    </HoverTip>
  )
}

/** Submit the prompt. The submit glyph keeps its brand colour. */
export function PromptSubmitButton(props: { onPress: () => void }) {
  const shortcut = useCommandShortcut("input.submit")

  return (
    <HoverTip hint={p("Send the message")} shortcut={shortcut()} onPress={props.onPress}>
      <text fg={brand} paddingLeft={2} paddingRight={1}>
        {icons.submit}
      </text>
    </HoverTip>
  )
}
