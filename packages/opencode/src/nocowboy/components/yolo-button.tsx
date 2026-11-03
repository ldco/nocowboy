import { createMemo } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { useSDK } from "@tui/context/sdk"
import { useSync } from "@tui/context/sync"
import { useToast } from "@tui/ui/toast"
import { p } from "@tui/context/i18n"
import { isAllowEverythingConfig } from "@/nocowboy/permission/allow-everything-config"
import { icons } from "@/nocowboy/icons"
import { useActionItem } from "./action-hint"

export function YoloButton() {
  const { theme } = useTheme()
  const sdk = useSDK()
  const sync = useSync()
  const toast = useToast()

  // The synced config is the source of truth, so the button reflects YOLO
  // enabled from another session, the command palette or a previous run —
  // not just a click on this instance.
  const active = createMemo(() => isAllowEverythingConfig(sync.data.config.permission))

  const toggle = async () => {
    const next = !active()
    try {
      const result = await sdk.client.permission.allowEverything({ enable: next })
      if (result.error) throw result.error
      toast.show({
        variant: next ? "warning" : "info",
        message: next
          ? "YOLO mode on — all permission prompts are suppressed"
          : "YOLO mode off — permission prompts restored",
      })
    } catch {
      toast.show({
        variant: "error",
        message: `Failed to ${next ? "enable" : "disable"} YOLO mode`,
      })
    }
  }

  const action = useActionItem(() => ({
    hint: active()
      ? p("YOLO on — click to restore permission prompts")
      : p("YOLO off — click to stop asking for permission"),
    icon: active() ? icons.lockOpen : icons.lockClosed,
    run: () => void toggle(),
  }))

  const fg = () => (active() || action.focused() ? theme.accent : theme.textMuted)

  return (
    <text
      fg={fg()}
      paddingLeft={1}
      paddingRight={1}
      onMouseOver={() => action.hover()}
      onMouseUp={() => toggle()}
    >
      {active() ? icons.lockOpen : icons.lockClosed}
    </text>
  )
}
