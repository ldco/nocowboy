/**
 * Open-escalation indicator for the session sidebar.
 *
 * No separate screen: one row that names how many blockers are open and their
 * severity mix, colored by the most severe one. The list is read from NUTAUSIK
 * through the shared MemoryAdapter — the same persistence the handoff and the
 * `escalate` tool use — so the badge can never disagree with the record.
 */
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import type { RGBA } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useProject } from "@tui/context/project"
import { useDialog } from "@tui/ui/dialog"
import { useBindings } from "@tui/keymap"
import { callTool } from "@/nocowboy/nutausik-client"
import { icons } from "@/nocowboy/icons"
import * as Log from "@nocowboy/core/util/log"
import { escalationBadge, parseOpenEscalations, type EscalationView } from "./escalation-badge"
import { DialogEscalations } from "./dialog-escalations"

const log = Log.create({ service: "tui.escalation-row" })

const POLL_MS = 15_000

/**
 * The badge line itself, free of contexts so it can be rendered headlessly.
 * `onOpen` is the action behind the row (ADR-015 §5): the badge is an entry
 * point into the escalation list, not a label.
 */
export function EscalationBadgeLine(props: { text: string; color: string | RGBA; onOpen?: () => void }) {
  return (
    <text fg={props.color} wrapMode="none" onMouseDown={props.onOpen}>
      {icons.warning} {props.text} — alt+e
    </text>
  )
}

export function EscalationRow() {
  const { theme } = useTheme()
  const project = useProject()
  const dialog = useDialog()
  const [open, setOpen] = createSignal<EscalationView[]>([])

  const load = async () => {
    const directory = project.instance.directory()
    if (!directory) return
    const result = await callTool("nutausik_escalation_list", { include_acked: false }, { projectDir: directory })
    if (!result.ok) return
    try {
      setOpen(parseOpenEscalations(result.text))
    } catch (error) {
      // A malformed listing must not blank the sidebar; keep the last known badge.
      log.warn("escalation listing was not valid JSON", { error: String(error) })
    }
  }

  onMount(() => {
    void load()
    const timer = setInterval(() => {
      void load()
    }, POLL_MS)
    onCleanup(() => clearInterval(timer))
  })

  const badge = () => escalationBadge(open())
  const color = () => {
    const current = badge()
    if (!current) return theme.textMuted
    return current.severity === "P0" ? theme.error : current.severity === "P1" ? theme.warning : theme.textMuted
  }

  // ADR-015 §5: the badge is an entry point, not a label. Clicking it opens the
  // list where an escalation can be acknowledged or resolved with evidence. The
  // warning glyph is deliberate: the roadmap finish control uses the flag, and
  // two different mechanisms must not share one icon.
  const openList = () => {
    const current = open()
    if (current.length === 0) return
    // `replace` renders the element under the dialog's own owner, which is what
    // keeps DialogEscalations' contexts (dialog, theme, project) alive.
    dialog.replace(() => <DialogEscalations escalations={current} onChanged={() => void load()} />)
  }

  // The keyboard path is the one that always works: a mouse click on a sidebar
  // row is not guaranteed by the renderer, and the badge must not depend on it.
  useBindings(() => ({
    enabled: open().length > 0,
    bindings: [
      {
        key: "alt+e",
        desc: "Open escalations",
        group: "Sidebar",
        cmd: openList,
      },
    ],
  }))

  return (
    <Show when={badge()}>
      {(value) => <EscalationBadgeLine text={value().text} color={color()} onOpen={openList} />}
    </Show>
  )
}
