import { useProject } from "@tui/context/project"
import { useSync } from "@tui/context/sync"
import { useRoute } from "@tui/context/route"
import { useSDK } from "@tui/context/sdk"
import { useDialog } from "@tui/ui/dialog"
import { DialogPrompt } from "@tui/ui/dialog-prompt"
import { DialogMcp } from "@/nocowboy/cli/cmd/tui/component/dialog-mcp"
import { DialogSelect } from "@tui/ui/dialog-select"
import { DialogSettingsModel } from "@/nocowboy/cli/cmd/tui/component/dialog-settings-model"
import { DialogSettingsAgent } from "@/nocowboy/cli/cmd/tui/component/dialog-settings-agent"
import { createEffect, createMemo, createSignal, createResource, onCleanup, onMount, Show, For, type JSX } from "solid-js"
import { mark as fdMark } from "@/nocowboy/diagnostics/fd-probe"
import { useTheme } from "@tui/context/theme"
import { useI18n } from "@tui/context/i18n"
import { isTurnAbortTimeout, turnAbortSignal } from "@/nocowboy/cli/cmd/tui/abort-turn" // nocowboy_change - bounded ESC abort
import { useTuiConfig } from "@tui/context/tui-config"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import { TuiPluginRuntime } from "@tui/plugin/runtime"
import { RGBA, TextAttributes } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { getScrollAcceleration } from "@tui/util/scroll"
import { WorkspaceLabel } from "@/nocowboy/cli/cmd/tui/component/workspace-label"
import { useBindings } from "@tui/keymap"
import { DialogProvider } from "@/nocowboy/cli/cmd/tui/component/dialog-provider"
import { DialogCommandInfo } from "@/nocowboy/cli/cmd/tui/component/dialog-command-info"
import * as Clipboard from "@tui/util/clipboard"
import { useToast } from "@tui/ui/toast"
import { slashDisplay } from "@/nocowboy/cli/cmd/command-display"
import * as Log from "@nocowboy/core/util/log"
import { errorMessage } from "@/util/error"
import { LanguageRow } from "@/nocowboy/cli/cmd/tui/component/language-row"
import { EscalationRow } from "@/nocowboy/cli/cmd/tui/component/escalation-row"
import { WorkspaceLeaseRow } from "@/nocowboy/cli/cmd/tui/component/workspace-lease-row"
import { SettingsFieldRow } from "@/nocowboy/cli/cmd/tui/component/settings-field-row"
import {
  applySettingsPatch,
  fieldPatch,
  fieldValue,
  isFieldLocked,
  parseSettingsInput,
  readPath,
  saveSettingsField,
  settingsSections,
  type SettingsField,
} from "@/nocowboy/cli/cmd/tui/component/settings-config-model"
import { t } from "@tui/context/i18n"
import { RoadmapChecklistView } from "@/nocowboy/plugins/sidebar-roadmap"
import { readRoadmapChecklist } from "@/nocowboy/plugins/roadmap-checklist-source"
import { createRoadmapRevision } from "@/nocowboy/plugins/roadmap-live"
import { icons } from "@/nocowboy/icons"
import { collectActivity, systemStatusLine, type ActivityEntry } from "@/nocowboy/components/activity-log"
import { Spinner } from "@tui/component/spinner"
import {
  SIDEBAR_DIVIDER_WIDTH,
  sidebarWidth,
  useSidebarResize,
} from "@/nocowboy/cli/cmd/tui/context/sidebar-state"
import { ProblemsTab } from "@/nocowboy/cli/cmd/tui/routes/session/problems-view"

let _historyScrollbox: any = undefined

const log = Log.create({ service: "tui.sidebar" })

type SidebarTab = "info" | "roadmap" | "activity" | "problems" | "history" | "commands" | "settings"
const brand = RGBA.fromInts(0xff, 0x68, 0x00)

/**
 * One-column drag handle on the sidebar's left edge. The sidebar is anchored to
 * the RIGHT, so this divider sits immediately left of it (`terminalWidth -
 * width - 1`) and moving it left widens the sidebar. The pointer tracking
 * itself lives on the containing row (see routes/session and app), since a
 * one-column target loses the pointer as soon as the drag starts.
 */
export function SidebarDivider() {
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()
  const resize = useSidebarResize(() => dimensions().width)

  return (
    <box
      width={SIDEBAR_DIVIDER_WIDTH}
      height="100%"
      flexShrink={0}
      border={["left"]}
      borderColor={resize.dragging() ? theme.accent : theme.border}
      backgroundColor={resize.dragging() ? theme.accent : undefined}
      onMouseDown={(event: any) => {
        event?.preventDefault?.()
        resize.begin()
      }}
      onMouseDrag={(event: any) => {
        event?.preventDefault?.()
        resize.dragTo(event.x)
      }}
      onMouseMove={(event: any) => {
        event?.preventDefault?.()
        resize.dragTo(event.x)
      }}
      onMouseUp={() => resize.end()}
      onMouseDragEnd={() => resize.end()}
    />
  )
}

/**
 * One icon per tab, spread across the fixed-width sidebar, plus a hint line
 * that names the hovered tab (or the active one). Long localized labels used to
 * wrap "Settings" onto a second row; icons never do, and the hint gives every
 * icon a label without spending a column per tab.
 */
function TabBar(props: {
  active: SidebarTab
  onSelect: (tab: SidebarTab) => void
  /** Tabs with nothing to show render muted so the eye skips them. */
  muted?: (tab: SidebarTab) => boolean
  /** Tabs the user disabled in config (the Activity log is opt-out). */
  hidden?: (tab: SidebarTab) => boolean
}) {
  const { theme } = useTheme()
  const t = useI18n()
  const [hovered, setHovered] = createSignal<SidebarTab>()
  const tabs: { key: SidebarTab; labelKey: Parameters<typeof t>[0]; icon: string }[] = [
    { key: "info", labelKey: "sidebar.info", icon: icons.info },
    { key: "roadmap", labelKey: "sidebar.roadmap", icon: icons.roadmap },
    { key: "activity", labelKey: "sidebar.activity", icon: icons.bolt },
    { key: "problems", labelKey: "sidebar.problems", icon: icons.warning },
    { key: "history", labelKey: "sidebar.history", icon: icons.history },
    { key: "commands", labelKey: "sidebar.templates", icon: icons.commands },
    { key: "settings", labelKey: "settings.title", icon: icons.settings },
  ]
  const tip = createMemo(
    () => tabs.find((tab) => tab.key === (hovered() ?? props.active)) ?? tabs[0]!,
  )
  return (
    <box flexDirection="column" flexShrink={0} paddingBottom={1}>
      <box flexDirection="row" flexShrink={0} justifyContent="space-between">
        <For each={tabs.filter((tab) => !props.hidden?.(tab.key))}>
          {(tab) => (
            <text
              fg={
                props.active === tab.key
                  ? brand
                  : props.muted?.(tab.key)
                    ? theme.textMuted
                    : theme.text
              }
              onMouseOver={() => setHovered(tab.key)}
              onMouseOut={() => setHovered((current) => (current === tab.key ? undefined : current))}
              onMouseDown={(e: any) => { e?.preventDefault?.(); props.onSelect(tab.key) }}
            >
              {tab.icon}
            </text>
          )}
        </For>
      </box>
      <text fg={theme.textMuted} wrapMode="none">
        {t("sidebar.tabHint", { name: t(tip().labelKey) })}
      </text>
    </box>
  )
}

function HistoryTab(props: {
  list: any[]
  currentID?: string
  selectedIdx: number
  onNavigate: (sessionID: string) => void
  onSelectIdx: (idx: number) => void
}) {
  const { theme } = useTheme()

  const ago = (ts: number) => {
    const diff = Date.now() - ts
    if (diff < 60000) return "now"
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m`
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h`
    return `${Math.floor(diff / 86400000)}d`
  }

  return (
    <Show when={props.list.length > 0} fallback={<text fg={theme.textMuted}>{t("sidebar.noSessions")}</text>}>
      <For each={props.list}>
        {(s: any, idx) => (
          <text
            fg={s.id === props.currentID ? brand : idx() === props.selectedIdx ? theme.text : theme.textMuted}
            attributes={s.id === props.currentID ? TextAttributes.BOLD : 0}
            onMouseDown={(e: any) => { e?.preventDefault?.(); props.onSelectIdx(idx()); props.onNavigate(s.id) }}
            wrapMode="none"
          >
            {ago(s.time?.updated ?? 0)} {s.title}
          </text>
        )}
      </For>
    </Show>
  )
}

function SettingsTab() {
  const { theme } = useTheme()
  const sync = useSync()
  const dialog = useDialog()
  const sdk = useSDK()
  const project = useProject()
  const toast = useToast()
  const [editing, setEditing] = createSignal<string | null>(null)
  const [saveError, setSaveError] = createSignal<string | null>(null)
  const [focusedKey, setFocusedKey] = createSignal<string | undefined>(undefined)

  const config = () => (sync.data.config ?? {}) as Record<string, unknown>
  const globalConfig = () => (sync.data.globalConfig ?? {}) as Record<string, unknown>
  const agentNames = createMemo(() => (sync.data.agent ?? []).map((agent) => agent.name).filter(Boolean))
  const sections = createMemo(() => settingsSections({ config: config(), agentNames: agentNames() }))
  const rows = createMemo(() => sections().flatMap((section) => section.fields))
  const focusedField = createMemo(() => rows().find((field) => field.key === focusedKey()) ?? rows()[0])

  const moveFocus = (delta: number) => {
    const list = rows()
    if (list.length === 0) return
    const current = list.findIndex((field) => field.key === focusedField()?.key)
    const next = current < 0 ? 0 : (current + delta + list.length) % list.length
    setFocusedKey(list[next]!.key)
  }

  useKeyboard((event) => {
    // A modal owns the keyboard while it is open.
    if (dialog.stack.length > 0) return
    if (editing()) {
      if (event.name === "escape") {
        event.preventDefault?.()
        setEditing(null)
        setSaveError(null)
      }
      return
    }
    if (event.name === "escape") {
      setSaveError(null)
      return
    }
    if (event.name === "up") {
      event.preventDefault?.()
      moveFocus(-1)
      return
    }
    if (event.name === "down") {
      event.preventDefault?.()
      moveFocus(1)
      return
    }
    if (event.name === "return") {
      event.preventDefault?.()
      const field = focusedField()
      if (field) activate(field)
    }
  })

  const save = (field: SettingsField, value: string | number | boolean | null) => {
    const directory = project.instance.directory() ?? ""
    // The patch and the optimistic state both use the config as it was before
    // this edit: recomputing after the optimistic write would drop the
    // permission shorthand that `fieldPatch` carries forward.
    const current = config()
    const patch = fieldPatch(field, value, current)
    sync.set("config", applySettingsPatch(current, patch) as typeof sync.data.config)
    setEditing(null)
    setSaveError(null)
    saveSettingsField({
      field,
      value,
      directory,
      config: current,
      update: (input) => sdk.client.config.update(input),
    })
      .then(() => {
        // The optimistic write only proves the field changed in memory; the
        // toast confirms the server persisted it.
        toast.show({ message: t("settings.saved"), variant: "success" })
      })
      .catch((error: unknown) => {
        // The server rejected or the request failed: undo the optimistic write.
        sync.set("config", current as typeof sync.data.config)
        const message = error instanceof Error ? error.message : String(error)
        const label = t(field.labelKey, field.labelParams)
        setSaveError(`${label}: ${message}`)
        toast.show({ message: t("settings.saveFailed", { field: label }), variant: "error" })
      })
  }

  const commit = (field: SettingsField, raw: string) => {
    const parsed = parseSettingsInput(field, raw)
    if (!parsed.ok) {
      setSaveError(`${t(field.labelKey, field.labelParams)}: ${parsed.error}`)
      return
    }
    save(field, parsed.value)
  }

  function openChoice(field: SettingsField) {
    const options = [
      ...(field.allowDefault ? ["default"] : []),
      ...(field.options ?? []),
    ].map((value) => ({
      value,
      title: value === "default" ? t("common.default") : value === "allow" ? t("permission.allow") : value === "ask" ? t("common.ask") : value === "deny" ? t("common.deny") : value,
      description:
        value === "allow"
          ? t("settings.permission.allowDesc")
          : value === "ask"
            ? t("settings.permission.askDesc")
            : value === "deny"
              ? t("settings.permission.denyDesc")
              : value === "default"
                ? t("settings.permission.defaultDesc")
                : undefined,
    }))
    dialog.replace(() => (
      <DialogSelect
        title={t(field.labelKey, field.labelParams)}
        options={options}
        current={fieldValue(config(), field) === null || fieldValue(config(), field) === undefined ? "default" : String(fieldValue(config(), field))}
        onSelect={(option: { value: string }) => {
          const parsed = parseSettingsInput(field, option.value)
          if (parsed.ok) save(field, parsed.value)
        }}
      />
    ))
  }

  function activate(field: SettingsField) {
    setSaveError(null)
    if (field.kind === "boolean") {
      save(field, fieldValue(config(), field) === true ? false : true)
      return
    }
    if (field.kind === "select") {
      openChoice(field)
      return
    }
    if (field.kind === "agent") {
      dialog.replace(() => <DialogSettingsAgent />)
      return
    }
    if (field.kind === "model") {
      if (field.key === "model") {
        dialog.replace(() => <DialogSettingsModel target={{ kind: "default" }} />)
        return
      }
      if (field.key === "small_model") {
        dialog.replace(() => <DialogSettingsModel target={{ kind: "small" }} />)
        return
      }
      const agent = field.path[1]
      if (agent) {
        dialog.replace(() => (
          <DialogSettingsModel target={{ kind: "agent", agent }} agentLabel={agent} />
        ))
        return
      }
    }
    setEditing(field.key)
  }

  const providers = createMemo(() => (sync.data.provider ?? []).filter((provider) => provider.id !== "nocowboy"))

  return (
    <box flexDirection="column" gap={1}>
      {/* nocowboy_change: language switcher (mirror: nocowboy/cli/cmd/tui/component/language-row) */}
      <LanguageRow />

      <Show when={saveError()}>
        <text fg={theme.error} wrapMode="word">
          {saveError()}
        </text>
      </Show>

      <For each={sections()}>
        {(section) => (
          <box flexDirection="column" gap={1} paddingTop={1}>
            <text attributes={TextAttributes.BOLD} fg={theme.text}>
              {t(section.titleKey)}
            </text>
            <Show when={section.id === "providers"}>
              <Show
                when={providers().length > 0}
                fallback={<text fg={theme.textMuted} wrapMode="word">{t("settings.providersHint")}</text>}
              >
                <For each={providers()}>
                  {(provider) => (
                    <text fg={theme.textMuted} wrapMode="none">
                      {icons.bullet} {provider.name}
                    </text>
                  )}
                </For>
              </Show>
              <text fg={theme.accent} onMouseDown={() => dialog.replace(() => <DialogProvider />)}>
                + {t("settings.connectProvider")}
              </text>
            </Show>
            <For each={section.fields}>
              {(field) => (
                <SettingsFieldRow
                  field={field}
                  config={config()}
                  globalConfig={globalConfig()}
                  value={fieldValue(config(), field)}
                  locked={isFieldLocked(field, readPath(config(), field.path))}
                  focused={focusedField()?.key === field.key}
                  editing={editing() === field.key}
                  onFocus={() => setFocusedKey(field.key)}
                  onStartEdit={() => {
                    setSaveError(null)
                    setFocusedKey(field.key)
                    setEditing(field.key)
                  }}
                  onOpenSelector={() => {
                    setFocusedKey(field.key)
                    activate(field)
                  }}
                  onCommit={(raw) => commit(field, raw)}
                />
              )}
            </For>
            <Show when={section.id === "tools"}>
              <text fg={theme.textMuted} onMouseDown={() => dialog.replace(() => <DialogMcp />)}>
                + {t("settings.addMcp")}
              </text>
            </Show>
          </box>
        )}
      </For>
    </box>
  )
}

type CommandEntry = {
  name: string
  display: string
  description: string
  source: "command" | "mcp" | "skill"
  agent?: string
  model?: string
  when?: string
  hints: string[]
  template: unknown
}

function CommandsTab() {
  const { theme } = useTheme()
  const sync = useSync()
  const sdk = useSDK()
  const route = useRoute()
  const dialog = useDialog()
  const toast = useToast()

  const sessionID = () => {
    if (route.data.type === "session") return route.data.sessionID
    return undefined
  }

  // Pick primary agent (first non-hidden with mode !== "primary" means subagent; primary is the main one)
  const primaryAgent = createMemo(() => {
    const agents = sync.data.agent
    const primary = agents.find((a: any) => a.mode === "primary" || a.name === "primary")
    if (primary) return primary.name
    // Fallback: first non-hidden
    const visible = agents.find((a: any) => !a.hidden)
    return visible?.name ?? ""
  })

  // Collect agentic commands from sync.data.command
  const entries = createMemo(() => {
    const items: CommandEntry[] = []

    for (const cmd of sync.data.command) {
      items.push({
        name: cmd.name,
        display: slashDisplay(cmd),
        description: cmd.description ?? "",
        source: cmd.source ?? "command",
        agent: cmd.agent,
        model: cmd.model,
        when: (cmd as typeof cmd & { when?: string }).when,
        hints: cmd.hints ?? [],
        template: cmd.template,
      })
    }

    items.sort((a, b) => a.display.localeCompare(b.display))
    return items
  })

  // Group by source: Commands, MCP, Skills
  const sections = createMemo(() => {
    const all = entries()
    const groups: { label: string; items: typeof all }[] = []
    const order = ["command", "mcp", "skill"]
    const labels: Record<string, string> = {
      command: t("palette.title"),
      mcp: t("mcp.title"),
      skill: t("skills.title"),
    }
    for (const src of order) {
      const filtered = all.filter((i) => i.source === src)
      if (filtered.length > 0) {
        groups.push({ label: labels[src] ?? src, items: filtered })
      }
    }
    return groups
  })

  const [executing, setExecuting] = createSignal<string | null>(null)

  const fireCommand = async (item: CommandEntry) => {
    const sid = sessionID()
    if (!sid) {
      toast.show({ message: t("session.noActive"), variant: "error" })
      return
    }

    // Show input dialog — user can type arguments or submit empty to run as-is
    const input = await DialogPrompt.show(dialog, item.display, {
      description: () => (
        <box flexDirection="column">
          <text fg={theme.textMuted}>{item.description}</text>
          <Show when={item.when}>
            <text fg={theme.textMuted}>{t("commands.when", { when: item.when ?? "" })}</text>
          </Show>
        </box>
      ),
      placeholder: t("commands.argumentsPlaceholder"),
    })
    if (input === null) return // user cancelled

    setExecuting(item.name)
    try {
      const result = await sdk.client.session.command({
        sessionID: sid,
        command: item.name,
        agent: item.agent ?? primaryAgent(),
        arguments: input,
      })
      if (result.error) {
        toast.show({ message: t("session.commandFailed", { error: result.error.data?.message ?? "unknown" }), variant: "error" })
      } else {
        toast.show({ message: t("session.executed", { command: item.display }), variant: "success" })
      }
    } catch (e: any) {
      toast.show({ message: t("session.commandError", { error: e?.message ?? e }), variant: "error" })
    } finally {
      setExecuting(null)
    }
  }

  const openInfo = (item: CommandEntry) => {
    dialog.replace(() => <DialogCommandInfo command={item} onRun={() => fireCommand(item)} />)
  }

  return (
    <box flexDirection="column" flexGrow={1}>
      {/* Hint text */}
      <box flexShrink={0} paddingBottom={1}>
        <text fg={theme.textMuted} wrapMode="word">
          {t("commands.hint")}
        </text>
      </box>

      <scrollbox flexGrow={1} paddingRight={1}>
        <For each={sections()}>
          {(sec) => (
            <box flexDirection="column" gap={1} paddingBottom={1}>
              <text fg={brand} attributes={TextAttributes.BOLD}>{sec.label}</text>
              <For each={sec.items}>
                {(item) => (
                  <box
                    flexDirection="column"
                    paddingLeft={1}
                    onMouseDown={() => openInfo(item)}
                  >
                    <text
                      fg={executing() === item.name ? theme.warning : theme.text}
                      wrapMode="none"
                    >
                      {executing() === item.name ? `${item.display}...` : item.display}
                    </text>
                    <text fg={theme.textMuted} wrapMode="word">{item.description}</text>
                    <Show when={item.when}>
                      <text fg={theme.textMuted} wrapMode="word">when: {item.when}</text>
                    </Show>
                  </box>
                )}
              </For>
            </box>
          )}
        </For>

        <Show when={entries().length === 0}>
          <text fg={theme.textMuted}>{t("sidebar.noCommands")}</text>
        </Show>
      </scrollbox>
    </box>
  )
}

function ActivityTab(props: { sessionID: string }) {
  const sync = useSync()
  const { theme } = useTheme()
  const sdk = useSDK()
  const project = useProject()
  const toast = useToast()
  const [busy, setBusy] = createSignal<{ id: string; kind: "stop" | "restart" }>()
  const processes = createMemo(() => sync.data.background_process[props.sessionID] ?? [])
  const processTerminal = (status: string) => status === "exited" || status === "failed" || status === "stopped"
  const processTone = (status: string) =>
    status === "ready" || status === "running"
      ? theme.success
      : status === "failed"
        ? theme.error
        : status === "starting" || status === "stopping"
          ? theme.warning
          : theme.textMuted
  const processLabel = (item: { description?: string; command: string }) => item.description?.trim() || item.command

  async function processAction(kind: "stop" | "restart", item: { id: string; status: string }) {
    if (busy() || (kind === "stop" && processTerminal(item.status))) return
    setBusy({ id: item.id, kind })
    try {
      const workspace = project.workspace.current()
      const result =
        kind === "stop"
          ? await sdk.client.backgroundProcess.stop({ processID: item.id, workspace })
          : await sdk.client.backgroundProcess.restart({ processID: item.id, workspace })
      if (result.error) {
        toast.show({
          variant: "error",
          title: kind === "stop" ? t("activity.stopProcessFailed") : t("activity.restartProcessFailed"),
          message: errorMessage(result.error),
        })
      } else {
        toast.show({
          variant: "success",
          message: kind === "stop" ? t("activity.stopDone") : t("activity.restartDone"),
        })
      }
    } catch (err) {
      toast.show({
        variant: "error",
        title: kind === "stop" ? "Failed to stop process" : "Failed to restart process",
        message: errorMessage(err),
      })
    } finally {
      setBusy(undefined)
    }
  }

  const [stopping, setStopping] = createSignal(false)
  function stopTurn() {
    if (stopping()) return
    setStopping(true)
    toast.show({ variant: "info", message: t("activity.stopping") })
    void sdk.client.session
      .abort({ sessionID: props.sessionID }, { signal: turnAbortSignal() })
      .then(() => toast.show({ variant: "success", message: t("status.interruptStopped") }))
      .catch((err) => {
        toast.show({
          variant: "error",
          title: t("activity.stopTurnFailed"),
          message: isTurnAbortTimeout(err) ? t("status.interruptTimeout") : errorMessage(err),
        })
      })
      .finally(() => setStopping(false))
  }
  // A running entry must visibly age even when the server sends no new output.
  const [now, setNow] = createSignal(Date.now())
  const [expanded, setExpanded] = createSignal<string>()
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const entries = createMemo(() => {
    const messages = sync.data.message[props.sessionID] ?? []
    return collectActivity({
      messages: messages as Array<{ id: string }>,
      parts: sync.data.part as Record<string, Array<any> | undefined>,
      now: now(),
    })
  })

  const clock = (ts: number) =>
    new Date(ts).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
  const duration = (entry: ActivityEntry) => {
    const seconds = Math.round((entry.durationMs ?? 0) / 1000)
    if (seconds < 60) return `${seconds}с`
    const minutes = Math.floor(seconds / 60)
    return `${minutes}м ${seconds % 60}с`
  }
  const color = (entry: ActivityEntry) =>
    entry.status === "running" ? theme.warning : entry.status === "error" ? theme.error : theme.success
  const lastLine = (text: string) => {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean)
    return lines.at(-1) ?? ""
  }

  // ---------------------------------------------------------------------------
  // Global system truth. The roadmap tab used to say "In review" while this tab
  // showed nothing and the chat looked idle, because each surface guessed at the
  // state independently. This line is the single operator-facing answer to
  // "what is the machine doing right now?", including a heartbeat: a busy
  // session that stops producing updates for 30s is called out as unresponsive
  // instead of showing a spinner forever.
  // ---------------------------------------------------------------------------
  const sessionStatus = createMemo(() => sync.data.session_status?.[props.sessionID]?.type ?? "idle")
  const working = createMemo(() => sessionStatus() !== "idle")
  const runningTools = createMemo(() => entries().filter((entry) => entry.status === "running"))
  const activeProcesses = createMemo(() => processes().filter((item) => !processTerminal(item.status)))
  const auditing = createMemo(() => runningTools().some((entry) => entry.tool === "completion_audit"))
  // A fingerprint of everything that proves work is moving: message count, tool
  // states and streamed text length. It deliberately excludes the 1s clock so a
  // ticking `now()` can never fake a heartbeat.
  const dataVersion = createMemo(() => {
    const messages = sync.data.message[props.sessionID] ?? []
    let stamp = messages.length
    for (const message of messages) {
      for (const part of sync.data.part[message.id] ?? []) {
        if (part?.type === "text") stamp += part.text?.length ?? 0
        else if (part?.type === "tool") {
          const state = part.state as { status?: string; time?: { start?: number; end?: number } }
          stamp += state.time?.end ?? state.time?.start ?? 0
          stamp += String(state.status ?? "").length
        }
      }
    }
    stamp += processes().length
    for (const item of processes()) stamp += String(item.status).length + (item.time?.updated ?? 0)
    return stamp
  })
  const [lastSeen, setLastSeen] = createSignal(Date.now())
  createEffect(() => {
    void dataVersion()
    setLastSeen(Date.now())
  })
  const silentMs = createMemo(() => (working() ? Math.max(0, now() - lastSeen()) : 0))
  // Same rule as systemStatusLine: a running tool is work, not a hang.
  const unresponsive = createMemo(() => silentMs() >= 30_000 && runningTools().length === 0)
  const pulse = createMemo(() => (working() ? "|/-\\"[Math.floor(now() / 400) % 4] : "·"))
  const systemLine = createMemo(() => {
    const line = systemStatusLine({
      busy: working(),
      auditing: auditing(),
      runningTools: runningTools().length,
      background: activeProcesses().length,
      silentMs: silentMs(),
    })
    return t(line.key, line.params as never)
  })
  const systemColor = createMemo(() =>
    unresponsive() ? theme.error : auditing() || working() ? theme.warning : activeProcesses().length > 0 ? theme.info : theme.textMuted,
  )

  return (
    <scrollbox flexGrow={1} paddingRight={1}>
      <box flexDirection="column" paddingBottom={1} flexShrink={0}>
        <text fg={systemColor()} wrapMode="word">
          <b>{pulse()}</b> {systemLine()}
        </text>
        {/* The sidebar is 42 cells wide: the stop control must live on its own
            line, otherwise it overflows the row and clips to an unclickable
            "[stop". */}
        <Show when={unresponsive() || working()}>
          <text fg={theme.error} onMouseUp={stopTurn}>[{t("activity.stopTurn")}]</text>
        </Show>
      </box>

      <Show when={processes().length > 0}>
        <box flexDirection="column" paddingBottom={1}>
          <text fg={theme.text} attributes={TextAttributes.BOLD}>{t("sidebar.backgroundProcesses")}</text>
          <For each={processes()}>
            {(item) => (
              <box flexDirection="column" paddingBottom={1}>
                <text wrapMode="none">
                  <span style={{ fg: processTone(item.status) }}>{icons.connected}</span>
                  <span style={{ fg: theme.text }}> {processLabel(item)}</span>
                  <span style={{ fg: theme.textMuted }}>
                    {" · "}
                    {item.status}
                    {item.pid ? ` · PID ${item.pid}` : ""}
                  </span>
                </text>
                <Show when={!processTerminal(item.status)}>
                  <box flexDirection="row" gap={1}>
                    <text
                      fg={busy()?.id === item.id && busy()?.kind === "stop" ? theme.textMuted : theme.error}
                      onMouseUp={() => void processAction("stop", item)}
                    >
                      [{busy()?.id === item.id && busy()?.kind === "stop" ? t("process.stopping") : t("activity.stop")}]
                    </text>
                    <text
                      fg={busy()?.id === item.id && busy()?.kind === "restart" ? theme.textMuted : theme.warning}
                      onMouseUp={() => void processAction("restart", item)}
                    >
                      [{busy()?.id === item.id && busy()?.kind === "restart" ? t("process.restarting") : t("activity.restart")}]
                    </text>
                  </box>
                </Show>
              </box>
            )}
          </For>
        </box>
      </Show>
      <Show
        when={entries().length > 0}
        fallback={<text fg={theme.textMuted}>{t("activity.empty")}</text>}
      >
        <For each={entries()}>
          {(entry) => (
            <box
              flexDirection="column"
              paddingBottom={1}
              onMouseDown={() => setExpanded((current) => (current === entry.id ? undefined : entry.id))}
            >
              <text wrapMode="none">
                <span style={{ fg: theme.textMuted }}>{clock(entry.started)} </span>
                <span style={{ fg: color(entry) }}>{entry.status === "running" ? "⟳" : entry.status === "error" ? "✗" : "✓"}</span>
                <span style={{ fg: theme.text }}> {entry.tool}</span>
                <span style={{ fg: theme.textMuted }}> · {duration(entry)}</span>
              </text>
              <Show when={entry.summary}>
                <text fg={theme.textMuted} wrapMode="none">{entry.summary}</text>
              </Show>
              <Show when={entry.output}>
                <text fg={entry.status === "error" ? theme.error : theme.textMuted} wrapMode="none">
                  {expanded() === entry.id ? entry.output : lastLine(entry.output!)}
                </text>
              </Show>
              <Show when={entry.status === "running"}>
                <box flexDirection="row" gap={1}>
                  <Spinner color={theme.warning}>{t("activity.running")}</Spinner>
                  <text fg={theme.error} onMouseUp={stopTurn}>[{t("activity.stopTurn")}]</text>
                </box>
              </Show>
            </box>
          )}
        </For>
      </Show>
    </scrollbox>
  )
}

export function Sidebar(props: { sessionID: string; overlay?: boolean }) {
  const project = useProject()
  const sync = useSync()
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const route = useRoute()
  const sdk = useSDK()
  const toast = useToast()
  const dialog = useDialog()
  const dimensions = useTerminalDimensions()
  // Restore the persisted width and keep it inside the terminal-safe range.
  useSidebarResize(() => dimensions().width)
  log.debug("sidebar.mount", { sessionID: props.sessionID, overlay: props.overlay })
  fdMark("sidebar:mount")
  onCleanup(() => fdMark("sidebar:unmount"))
  const session = createMemo(() => sync.session.get(props.sessionID))
  const workspace = () => {
    const workspaceID = session()?.workspaceID
    if (!workspaceID) return
    return project.workspace.get(workspaceID)
  }
  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const [tab, setTab] = createSignal<SidebarTab>("info")
  // Mount the roadmap on first visit, then keep it alive with `visible` so its
  // hidden rows and expanded done block survive switching tabs.
  const [roadmapMounted, setRoadmapMounted] = createSignal(false)
  createEffect(() => {
    fdMark(`sidebar:tab:${tab()}`)
    if (tab() === "roadmap") setRoadmapMounted(true)
  })
  const [selectedIdx, setSelectedIdx] = createSignal(0)
  const [navigating, setNavigating] = createSignal(false)

  // "Is there anything left to do?" for the roadmap tab. The roadmap view owns
  // this data only after the tab is opened, so the shell keeps its own live
  // read: no actionable work means the tab icon is muted, not hidden.
  //
  // The poll is gated on the tab being visible: a hidden tab was re-reading the
  // roadmap every 10 s for nothing, and the parse is what grew the process's
  // anonymous memory (docs/analysis/roadmap-repoll-memory-2026-11.md). The
  // watcher still refreshes on a real file change while the tab is hidden, and
  // becoming visible refreshes immediately, so the badge cannot go stale from a
  // real edit — only a filesystem that drops watch events loses the fallback.
  const roadmapLive = createRoadmapRevision({
    root: () => project.instance.directory() ?? "",
    visible: () => tab() === "roadmap",
    pollMs: 10_000,
  })
  const roadmapPending = createMemo(() => {
    void roadmapLive.revision()
    const directory = project.instance.directory()
    if (!directory) return true
    const read = readRoadmapChecklist(directory)
    // An unavailable roadmap is not an empty one: keep the tab at full contrast.
    if (!read.checklist) return true
    // Review is pending work too: the audit still has to accept it.
    return read.checklist.active.length > 0 || read.checklist.review.length > 0 || read.checklist.merged.length > 0
  })

  const [sessions] = createResource(async () => {
    const result = await sdk.client.experimental.session.list(
      { directory: null as any },
      { throwOnError: false },
    )
    return result.data ?? []
  })

  const list = createMemo(() => {
    const items = sessions() ?? []
    return items
      .filter((s: any) => !s.parentID)
      .sort((a: any, b: any) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
      .slice(0, 50)
  })

  const currentID = createMemo(() =>
    route.data.type === "session" ? route.data.sessionID : undefined,
  )

  const shareSession = async (sessionID: string) => {
    log.debug("shareSession.start", { sessionID })
    const sess = sync.session.get(sessionID)
    const existingUrl = sess?.share?.url
    if (existingUrl) {
      log.debug("shareSession.existing-url", { sessionID })
      await Clipboard.copy(existingUrl)
      toast.show({ message: t("session.shareCopied"), variant: "success" })
      return
    }
    try {
      const res = await sdk.client.session.share({ sessionID })
      log.debug("shareSession.response", { keys: Object.keys(res).join(","), hasError: !!(res as any).error })
      const d = (res as any).data
      if (d?.share?.url) {
        await Clipboard.copy(d.share.url)
        log.debug("shareSession.copied", { sessionID })
        toast.show({ message: t("session.shareCopied"), variant: "success" })
      } else {
        toast.show({ message: t("session.shareFailed"), variant: "error" })
      }
    } catch (e: any) {
      log.error("shareSession.failed", { sessionID, error: e?.message ?? String(e) })
      toast.show({ message: e?.message ?? t("session.shareFailed"), variant: "error" })
    }
  }

  // The Activity log is on by default; `feedback.activity_log: false` removes
  // the tab (and its keyboard slots) without touching the transcript.
  const activityLog = createMemo(
    () => (sync.data.config as { feedback?: { activity_log?: boolean } }).feedback?.activity_log !== false,
  )
  const tabKeys = createMemo<SidebarTab[]>(() => [
    "info",
    "roadmap",
    ...(activityLog() ? ["activity" as const] : []),
    "problems",
    "history",
    "commands",
    "settings",
  ])

  useBindings(() => ({
    enabled: true,
    bindings: [
      {
        key: "alt+left",
        desc: "Previous tab",
        group: "Sidebar",
        cmd: () => {
          const keys = tabKeys()
          const idx = keys.indexOf(tab())
          setTab(keys[(idx - 1 + keys.length) % keys.length] as SidebarTab)
          setSelectedIdx(0)
        },
      },
      {
        key: "alt+right",
        desc: "Next tab",
        group: "Sidebar",
        cmd: () => {
          const keys = tabKeys()
          const idx = keys.indexOf(tab())
          setTab(keys[(idx + 1) % keys.length] as SidebarTab)
          setSelectedIdx(0)
        },
      },
    ],
  }))

  useBindings(() => ({
    enabled: tab() === "history",
    bindings: [
      {
        key: "alt+up",
        desc: "Previous session",
        group: "Sidebar",
        cmd: () => {
          setNavigating(true)
          const next = selectedIdx() > 0 ? selectedIdx() - 1 : 0
          log.debug("key.up", { from: selectedIdx(), to: next })
          setSelectedIdx(next)
          setTimeout(() => _historyScrollbox?.scrollTo(next), 0)
        },
      },
      {
        key: "alt+down",
        desc: "Next session",
        group: "Sidebar",
        cmd: () => {
          setNavigating(true)
          const len = list().length
          const next = selectedIdx() < len - 1 ? selectedIdx() + 1 : len - 1
          log.debug("key.down", { from: selectedIdx(), to: next, len })
          setSelectedIdx(next)
          setTimeout(() => _historyScrollbox?.scrollTo(next), 0)
        },
      },
    ],
  }))

  useBindings(() => ({
    enabled: tab() === "history" && navigating(),
    bindings: [
      {
        key: "return",
        desc: "Open selected session",
        group: "Sidebar",
        cmd: () => {
          setNavigating(false)
          const s = list()[selectedIdx()]
          if (s) route.navigate({ type: "session", sessionID: s.id })
        },
      },
    ],
  }))

  return (
    <box
      backgroundColor={theme.backgroundPanel}
      width={sidebarWidth()}
      height="100%"
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      paddingRight={2}
      position={props.overlay ? "absolute" : "relative"}
    >
      <TabBar
        active={tab()}
        onSelect={(t) => { setTab(t); setSelectedIdx(0) }}
        muted={(key) => key === "roadmap" && !roadmapPending() && (sync.data.todo[props.sessionID]?.length ?? 0) === 0}
        hidden={(key) => key === "activity" && !activityLog()}
      />

      {/* Info Tab — original sidebar content */}
      <Show when={tab() === "info"}>
        <Show when={session()} fallback={<text fg={theme.textMuted}>{t("sidebar.noActiveSession")}</text>}>
          <scrollbox flexGrow={1}><box flexShrink={0} gap={1} paddingRight={1}><TuiPluginRuntime.Slot name="sidebar_title" mode="single_winner" session_id={props.sessionID} title={session()!.title} share_url={session()!.share?.url}><box paddingRight={1}><text fg={theme.text}><b>{session()!.title}</b></text><Show when={session()!.workspaceID}><text fg={theme.textMuted}><Show when={workspace()} fallback={<WorkspaceLabel type="unknown" name={session()!.workspaceID!} status="error" icon />}>{(item: any) => <WorkspaceLabel type={item().type} name={item().name} status={project.workspace.status(item().id) ?? "error"} icon />}</Show></text></Show><Show when={session()!.share?.url}><text fg={theme.textMuted}>{session()!.share!.url}</text></Show></box></TuiPluginRuntime.Slot><TuiPluginRuntime.Slot name="sidebar_content" session_id={props.sessionID} /></box></scrollbox><box flexShrink={0} gap={1} paddingTop={1}><text fg={theme.textMuted} wrapMode="word">{project.data.instance.path.directory}{sync.data.vcs?.branch ? ":" + sync.data.vcs.branch : ""}</text><text fg={theme.textMuted} wrapMode="none"><span style={{ fg: theme.success }}>{icons.bullet}</span> <b>NoCowboy</b> <span>{InstallationVersion}</span></text><WorkspaceLeaseRow /><EscalationRow /></box>
        </Show>
      </Show>

      {/* Roadmap Tab — dedicated surface; the widget owns its own scrolling and
          stays mounted (visible=false elsewhere) so state survives tab switches. */}
      <Show when={roadmapMounted()}>
        <box flexDirection="column" flexGrow={1} minHeight={0} visible={tab() === "roadmap"}>
          <box flexShrink={0}>
            <TuiPluginRuntime.Slot name="sidebar_roadmap_tasks" session_id={props.sessionID} />
          </box>
          <TuiPluginRuntime.Slot
            name="sidebar_roadmap"
            mode="single_winner"
            session_id={props.sessionID}
            visible={() => tab() === "roadmap"}
          >
            <RoadmapChecklistView
              session_id={props.sessionID}
              visible={() => tab() === "roadmap"}
            />
          </TuiPluginRuntime.Slot>
        </box>
      </Show>

      {/* Activity Tab — persistent operation log: every tool run, its status,
          duration and last live line. */}
      <Show when={tab() === "activity"}>
        <ActivityTab sessionID={props.sessionID} />
      </Show>

      {/* Problems Tab — deterministic progress states: working / waiting /
          stalled / loop / zombie, with nudge and handoff actions. */}
      <Show when={tab() === "problems"}>
        <ProblemsTab />
      </Show>

      {/* History Tab — session list / nocowboy_change start */}
      <Show when={tab() === "history"}>
        <box flexDirection="row" flexShrink={0} gap={2}>
          <text fg={brand} onMouseDown={() => route.navigate({ type: "home" })}>[+ {t("sidebar.newSession")}]</text>
          <text fg={theme.textMuted} onMouseDown={() => { const s = list()[selectedIdx()]; if (s) { log.debug("share.click", { sessionID: s.id }); shareSession(s.id) } }}>[ {t("sidebar.share")} ]</text>
        </box>
        <box height={1} flexShrink={0} />
        <Show when={!sessions.loading} fallback={<text fg={theme.textMuted}>{t("sidebar.loading")}</text>}>
          <scrollbox ref={(r: any) => (_historyScrollbox = r)} flexGrow={1} scrollAcceleration={scrollAcceleration()}>
            <HistoryTab
              list={list()}
              currentID={currentID()}
              selectedIdx={selectedIdx()}
               onNavigate={(id) => route.navigate({ type: "session", sessionID: id })}
               onSelectIdx={setSelectedIdx}
             />
          </scrollbox>
        </Show>
      </Show>
      {/* Commands Tab — nocowboy_change start */}
      <Show when={tab() === "commands"}>
        <CommandsTab />
      </Show>

      {/* Settings Tab — direct config editor (see docs/features/settings-config-editor.md) */}
      <Show when={tab() === "settings"}>
        <scrollbox flexGrow={1} scrollAcceleration={scrollAcceleration()}>
          <SettingsTab />
        </scrollbox>
      </Show>
    </box>
  )
}
