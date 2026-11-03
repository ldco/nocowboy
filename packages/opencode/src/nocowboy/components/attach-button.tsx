import { useTheme } from "@tui/context/theme"
import { useOpencodeKeymap, useCommandShortcut } from "@tui/keymap"
import { p } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { useActionItem } from "./action-hint"

/**
 * Mouse affordance for the `prompt.attach` command, which opens a file picker
 * and attaches the chosen image or text file to the prompt. Rendered as a
 * compact monochrome paperclip icon.
 */
export function AttachButton() {
  const { theme } = useTheme()
  const keymap = useOpencodeKeymap()
  const shortcut = useCommandShortcut("prompt.attach")

  const attach = () => {
    void keymap.dispatchCommand("prompt.attach")
  }

  const action = useActionItem(() => ({
    hint: p("Attach a file — image or text"),
    shortcut: shortcut(),
    icon: icons.attach,
    run: attach,
  }))

  return (
    <text
      fg={action.focused() ? theme.text : theme.textMuted}
      paddingLeft={1}
      paddingRight={1}
      onMouseOver={() => action.hover()}
      onMouseUp={() => attach()}
    >
      {icons.attach}
    </text>
  )
}
