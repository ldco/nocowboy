/**
 * Open-escalation indicator for the session sidebar.
 *
 * No separate screen: one row that names how many blockers are open and their
 * severity mix, colored by the most severe one. The list is read from NUTAUSIK
 * through the shared MemoryAdapter — the same persistence the handoff and the
 * `escalate` tool use — so the badge can never disagree with the record.
 */
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { useProject } from "@tui/context/project"
import { callTool } from "@/nocowboy/nutausik-client"
import { icons } from "@/nocowboy/icons"
import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "tui.escalation-row" })

export type EscalationSeverity = "P0" | "P1" | "P2"

export type EscalationView = {
  id: string
  severity: EscalationSeverity
  reason: string
  target: string
}

const RANK: Record<EscalationSeverity, number> = { P0: 0, P1: 1, P2: 2 }

function isSeverity(value: unknown): value is EscalationSeverity {
  return value === "P0" || value === "P1" || value === "P2"
}

function parseOpen(raw: string): EscalationView[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  const out: EscalationView[] = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    if (typeof record.id !== "string" || !isSeverity(record.severity)) continue
    out.push({
      id: record.id,
      severity: record.severity,
      reason: typeof record.reason === "string" ? record.reason : "",
      target: typeof record.target === "string" ? record.target : "",
    })
  }
  return out
}

/**
 * One-line badge for open escalations. Undefined means "nothing to show", not
 * "zero": the row disappears instead of claiming the system is clean.
 */
export function escalationBadge(open: readonly EscalationView[]): { text: string; severity: EscalationSeverity } | undefined {
  if (open.length === 0) return undefined
  const counts: Record<EscalationSeverity, number> = { P0: 0, P1: 0, P2: 0 }
  for (const item of open) counts[item.severity]++
  const severity = open.reduce<EscalationSeverity>(
    (worst, item) => (RANK[item.severity] < RANK[worst] ? item.severity : worst),
    "P2",
  )
  const parts = (["P0", "P1", "P2"] as const).filter((level) => counts[level] > 0).map((level) => `${level} ${counts[level]}`)
  return {
    text: `${open.length} open · ${parts.join(" · ")}`,
    severity,
  }
}

const POLL_MS = 15_000

export function EscalationRow() {
  const { theme } = useTheme()
  const project = useProject()
  const [open, setOpen] = createSignal<EscalationView[]>([])

  const load = async () => {
    const directory = project.instance.directory()
    if (!directory) return
    const result = await callTool("nutausik_escalation_list", { include_acked: false }, { projectDir: directory })
    if (!result.ok) return
    try {
      setOpen(parseOpen(result.text))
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

  return (
    <Show when={badge()}>
      {(value) => (
        <text fg={color()} wrapMode="none">
          {icons.flag} {value().text}
        </text>
      )}
    </Show>
  )
}
