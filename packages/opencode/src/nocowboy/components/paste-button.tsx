import { useTheme } from "@tui/context/theme"
import { useOpencodeKeymap, useCommandShortcut } from "@tui/keymap"
import { p } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { useActionItem } from "./action-hint"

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

  const action = useActionItem(() => ({
    hint: p("Paste from the clipboard — image or text"),
    shortcut: shortcut(),
    icon: icons.paste,
    run: paste,
  }))

  return (
    <text
      fg={action.focused() ? theme.text : theme.textMuted}
      paddingLeft={1}
      paddingRight={1}
      onMouseOver={() => action.hover()}
      onMouseUp={() => paste()}
    >
      {icons.paste}
    </text>
  )
}
