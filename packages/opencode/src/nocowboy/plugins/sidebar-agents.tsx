import type { TuiPlugin, TuiPluginModule } from "@nocowboy/plugin/tui"
import { createMemo, For, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { useLocal } from "@tui/context/local"
import { t } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import * as Locale from "@/util/locale"

const id = "internal:nocowboy-sidebar-agents"

/** The sidebar is 42 cells wide; leave room for the icon column and padding. */
const TEXT_BUDGET = 36

type AgentRow = {
  sessionID: string
  /** Human-facing role name: "Главный агент" for the root, the agent's name for a child. */
  name: string
  /** Secondary line: the model for both kinds, plus the raw agent on the root. */
  detail?: string
  main: boolean
  busy: boolean
}

/** Every descendant session of `rootID` (children of children included). */
function descendants(rootID: string, sessions: readonly { id: string; parentID?: string }[]): string[] {
  const children = new Map<string, string[]>()
  for (const session of sessions) {
    if (!session.parentID) continue
    const list = children.get(session.parentID) ?? []
    list.push(session.id)
    children.set(session.parentID, list)
  }
  const out: string[] = []
  const queue = [...(children.get(rootID) ?? [])]
  while (queue.length > 0) {
    const sessionID = queue.shift()!
    out.push(sessionID)
    queue.push(...(children.get(sessionID) ?? []))
  }
  return out
}

function lastAgentMessage(messages: readonly { role: string }[]) {
  return messages.findLast((message) => message.role === "assistant") as
    | { agent?: string; providerID?: string; modelID?: string }
    | undefined
}

/**
 * The live agent list.
 *
 * The main session is always shown; a child session appears while it is busy and
 * disappears as soon as it goes idle, so the list tracks active work instead of
 * every subagent that ever ran. The agent name is primary because that is what
 * the user needs to tell parallel workers apart; the model is secondary and
 * stays a technical identifier.
 */
function View(props: { session_id: string }) {
  const sync = useSync()
  const local = useLocal()
  const { theme } = useTheme()

  const rows = createMemo<AgentRow[]>(() => {
    const all = sync.data.session ?? []
    const mainAgent = local.agent.current()?.name ?? "auto"
    const ids = [props.session_id, ...descendants(props.session_id, all)]
    const list: AgentRow[] = []

    for (const sessionID of ids) {
      const main = sessionID === props.session_id
      const status = sync.data.session_status?.[sessionID]
      const busy = status?.type === "busy" || status?.type === "retry"
      if (!main && !busy) continue

      const last = lastAgentMessage(sync.data.message?.[sessionID] ?? [])
      const rawName = last?.agent ?? (main ? mainAgent : "")
      const title = sync.session.get(sessionID)?.title?.trim()
      const fromTitle = title?.match(/@(\w+) subagent/)?.[1]
      const name = main ? t("agents.main") : rawName || fromTitle || t("agents.subagent")
      const task = main ? undefined : title && title !== sessionID ? title : undefined

      // The root's primary label is "Главный агент", so its raw agent id and
      // model live on the secondary line. A child's primary label is already the
      // agent name, so its secondary line is model + task.
      const detail = main
        ? [rawName, last?.modelID].filter(Boolean).join(" · ")
        : [last?.modelID, task].filter(Boolean).join(" · ")
      list.push({
        sessionID,
        name,
        ...(detail ? { detail } : {}),
        main,
        busy,
      })
    }

    // Main agent first, then active subagents in creation order (the order of
    // `ids`, which follows the session list).
    return list.sort((a, b) => Number(b.main) - Number(a.main))
  })

  return (
    <Show when={rows().length > 0}>
      <box flexDirection="column" gap={0}>
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          {t("agents.title")} · {rows().length}
        </text>
        <For each={rows()}>
          {(row) => (
            <box flexDirection="column">
              <text fg={row.busy ? theme.success : theme.textMuted} wrapMode="none">
                <span style={{ fg: row.busy ? theme.success : theme.textMuted }}>
                  {row.busy ? icons.connected : icons.disconnected}
                </span>{" "}
                <b>{Locale.truncate(row.name, TEXT_BUDGET)}</b>
              </text>
              <text fg={theme.textMuted} wrapMode="none">
                {Locale.truncate(row.detail ?? "", TEXT_BUDGET)}
              </text>
            </box>
          )}
        </For>
      </box>
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 220,
    slots: {
      sidebar_content(_ctx, props) {
        return <View session_id={props.session_id} />
      },
    },
  })
}

const plugin: TuiPluginModule & { id: string } = {
  id,
  tui,
}

export default plugin
