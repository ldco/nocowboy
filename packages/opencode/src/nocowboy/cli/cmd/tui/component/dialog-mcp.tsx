import { createMemo, createSignal } from "solid-js"
import { useLocal } from "@tui/context/local"
import { useSync } from "@tui/context/sync"
import { map, pipe, entries, sortBy } from "remeda"
import { DialogSelect, type DialogSelectRef, type DialogSelectOption } from "@tui/ui/dialog-select"
import { useTheme } from "@tui/context/theme"
import { TextAttributes } from "@opentui/core"
import { useSDK } from "@tui/context/sdk"
import { t } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"

function Status(props: { enabled: boolean; loading: boolean }) {
  const { theme } = useTheme()
  if (props.loading) {
    return <span style={{ fg: theme.textMuted }}>{t("status.loading")}</span>
  }
  if (props.enabled) {
    return <span style={{ fg: theme.success, attributes: TextAttributes.BOLD }}>{icons.check} {t("status.enabled")}</span>
  }
  return <span style={{ fg: theme.textMuted }}>{icons.disconnected} {t("status.disabled")}</span>
}

export function DialogMcp() {
  const local = useLocal()
  const sync = useSync()
  const sdk = useSDK()
  const [, setRef] = createSignal<DialogSelectRef<unknown>>()
  const [loading, setLoading] = createSignal<string | null>(null)

  const options = createMemo(() => {
    // Track sync data and loading state to trigger re-render when they change
    const mcpData = sync.data.mcp
    const loadingMcp = loading()

    return pipe(
      mcpData ?? {},
      entries(),
      sortBy(([name]) => name),
      map(([name, status]) => ({
        value: name,
        title: name,
        description: status.status === "failed" ? "failed" : status.status,
        footer: <Status enabled={local.mcp.isEnabled(name)} loading={loadingMcp === name} />,
        category: undefined,
      })),
    )
  })

  async function run(option: DialogSelectOption<string>, action: "start" | "stop") {
    // Prevent overlapping operations: two starts on one port race the proxy spawn.
    if (loading() !== null) return

    setLoading(option.value)
    try {
      await local.mcp[action](option.value)
      // Refresh MCP status from server
      const status = await sdk.client.mcp.status()
      if (status.data) {
        sync.set("mcp", status.data)
      } else {
        console.error("Failed to refresh MCP status: no data returned")
      }
    } catch (error) {
      console.error(`Failed to ${action} MCP:`, error)
    } finally {
      setLoading(null)
    }
  }

  const actions = createMemo(() => [
    {
      command: "dialog.mcp.start",
      title: "start",
      onTrigger: (option: DialogSelectOption<string>) => run(option, "start"),
    },
    {
      command: "dialog.mcp.stop",
      title: "stop",
      onTrigger: (option: DialogSelectOption<string>) => run(option, "stop"),
    },
    {
      // Space keeps working, now context-aware: start when stopped, stop when running.
      command: "dialog.mcp.toggle",
      title: "start/stop",
      onTrigger: (option: DialogSelectOption<string>) => run(option, local.mcp.isEnabled(option.value) ? "stop" : "start"),
    },
  ])

  return (
    <DialogSelect
      ref={setRef}
      title={t("mcp.title")}
      options={options()}
      actions={actions()}
      onSelect={(_option) => {
        // Don't close on select, only on escape
      }}
    />
  )
}
