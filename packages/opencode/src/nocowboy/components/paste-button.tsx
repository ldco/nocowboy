import { useTheme } from "@tui/context/theme"
import { useOpencodeKeymap, useCommandShortcut } from "@tui/keymap"
import { p } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { HoverTip } from "./hover-tip"

/**
 * Mouse affordance for the `prompt.paste` command. The command already reads the
 * system clipboard (image or text) and routes it through the same code path as
 * the keyboard shortcut, so the button is a thin dispatcher. Rendered as a
 * compact monochrome clipboard icon.
 */
export function PasteButton() {
  const { theme } = useTheme()
  const keymap = useOpencodeKeymap()
  const shortcut = useCommandShortcut("prompt.paste")

  const paste = () => {
    void keymap.dispatchCommand("prompt.paste")
  }

  return (
    <HoverTip hint={p("Paste from the clipboard — image or text")} shortcut={shortcut()} onPress={paste}>
      <text fg={theme.textMuted} paddingLeft={1} paddingRight={1}>
        {icons.paste}
      </text>
    </HoverTip>
  )
}
