import { For, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useDialog } from "@tui/ui/dialog"
import { useBindings } from "@tui/keymap"
import {
  buildStatsDevView,
  devModeEnvEnabled,
  readDevModeStats,
  type StatsDevFamilyView,
} from "@/nocowboy/session-metrics"

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function bar(value: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(value * width)))
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`
}

function familyLine(family: StatsDevFamilyView): string {
  const calls = family.calls > 0 ? `${family.successfulCalls}/${family.calls}` : "0/0"
  return `${family.family.padEnd(10)} ${bar(family.share)} ${percent(family.share).padStart(4)}  ${calls} calls  ${family.turns} turns`
}

export function StatsDevWidget(props: { configPath?: string }) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const stats = readDevModeStats({ configPath: props.configPath })
  const view = buildStatsDevView(stats, { collecting: devModeEnvEnabled() })

  useBindings(() => ({
    bindings: [
      { key: "return", desc: "Close dev stats", group: "Dialog", cmd: () => dialog.clear() },
      { key: "escape", desc: "Close dev stats", group: "Dialog", cmd: () => dialog.clear() },
    ],
  }))

  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          Developer stats (tool-call outcomes)
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc/enter
        </text>
      </box>

      <text fg={theme.textMuted}>
        {view.collecting
          ? "NOCOWBOY_DEV_MODE is on — collecting tool-call outcomes"
          : "NOCOWBOY_DEV_MODE is off — showing the last saved aggregate"}
      </text>

      <text fg={theme.text}>
        {`Turns: ${view.turns}   clean ${view.outcomes.clean} / loose ${view.outcomes.loose} / no-call ${view.outcomes["no-call"]} / malformed ${view.outcomes.malformed}`}
      </text>
      <text fg={theme.text}>
        {`Tool calls: ${view.successfulToolCalls}/${view.toolCalls} successful (${percent(view.share)})`}
      </text>

      <box height={1} />
      <text attributes={TextAttributes.BOLD} fg={theme.text}>
        Successful tool-call share by model family
      </text>
      <Show
        when={view.families.length > 0}
        fallback={<text fg={theme.textMuted}>No developer-mode events recorded yet.</text>}
      >
        <For each={view.families}>{(family) => <text fg={theme.text}>{familyLine(family)}</text>}</For>
      </Show>

      <Show when={view.recentParseErrors.length > 0}>
        <box height={1} />
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          Recent tool-parse errors
        </text>
        <For each={view.recentParseErrors.slice(0, 5)}>
          {(error) => (
            <text fg={theme.textMuted}>
              {`${new Date(error.time).toISOString().slice(11, 19)} ${error.family} ${error.tool ?? "-"}: ${error.error.slice(0, 80)}`}
            </text>
          )}
        </For>
      </Show>

      <box flexDirection="row" justifyContent="flex-end" paddingBottom={1}>
        <box paddingLeft={3} paddingRight={3} backgroundColor={theme.primary} onMouseUp={() => dialog.clear()}>
          <text fg={theme.selectedListItemText}>ok</text>
        </box>
      </box>
    </box>
  )
}
