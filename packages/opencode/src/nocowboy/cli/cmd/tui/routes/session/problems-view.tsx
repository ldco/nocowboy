/** @jsxImportSource @opentui/solid */
/**
 * Problems view — active agents grouped by deterministic progress state.
 *
 * The view itself is a pure function of `AgentProgressView[]` and injected
 * callbacks, so it renders in a test without providers. `ProblemsTab` is the
 * thin binding: it builds session snapshots from the existing sync store,
 * feeds them to `SessionProgressSource`, and routes the two actions to the
 * existing mailbox and handoff mechanisms.
 */
import type { ColorInput } from "@opentui/core"
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { useSync } from "@tui/context/sync"
import { useProject } from "@tui/context/project"
import { useToast } from "@tui/ui/toast"
import { useI18n } from "@tui/context/i18n"
import { useTheme } from "@tui/context/theme"
import { icons } from "@/nocowboy/icons"
import { FoldSection } from "@/nocowboy/components/fold-section"
import { errorMessage } from "@/util/error"
import {
  PROBLEM_STATE_ORDER,
  ProgressDetector,
  SessionProgressSource,
  groupAgents,
  handoffAgent,
  isProblemState,
  nudgeAgent,
  resolveProgressConfig,
  type AgentProgressView,
  type AgentState,
  type SessionProgressSnapshot,
} from "@/nocowboy/agent-teams"

/** The slice of the theme the view needs; lets it render in tests. */
export type ProblemsTheme = {
  text: ColorInput
  textMuted: ColorInput
  error: ColorInput
  warning: ColorInput
  success: ColorInput
  info: ColorInput
}

/** Labels are injected so the view stays free of i18n providers. */
export type ProblemsLabels = Record<AgentState, string> & {
  nudge: string
  handoff: string
  empty: string
}

export const DEFAULT_PROBLEMS_LABELS: ProblemsLabels = {
  working: "Работают",
  waiting: "Ожидают",
  stalled: "Застой",
  loop: "Цикл",
  zombie: "Мёртвые",
  nudge: "пинок",
  handoff: "передача",
  empty: "Нет проблем",
}

function stateColor(state: AgentState, theme: ProblemsTheme): ColorInput {
  switch (state) {
    case "stalled":
      return theme.error
    case "loop":
    case "waiting":
      return theme.warning
    case "zombie":
      return theme.textMuted
    case "working":
      return theme.success
  }
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}с`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}м`
  return `${Math.floor(minutes / 60)}ч ${minutes % 60}м`
}

/**
 * Only actionable problem states are rendered — `working` is healthy and lives
 * in the Activity tab. Rows are grouped in urgency order (waiting first,
 * zombie last) and every row carries the two operator actions. Selecting an
 * action is a mouse press, matching the rest of the sidebar.
 */
export function ProblemsView(props: {
  agents: readonly AgentProgressView[]
  theme: ProblemsTheme
  labels?: ProblemsLabels
  onNudge?: (agentID: string) => void
  onHandoff?: (agentID: string) => void
}) {
  const labels = createMemo(() => props.labels ?? DEFAULT_PROBLEMS_LABELS)
  const problems = createMemo(() => props.agents.filter((agent) => isProblemState(agent.state)))
  const groups = createMemo(() => groupAgents(problems()))

  return (
    <box flexDirection="column" flexGrow={1} paddingRight={1}>
      <Show
        when={problems().length > 0}
        fallback={<text fg={props.theme.textMuted} wrapMode="word">{labels().empty}</text>}
      >
        <For each={PROBLEM_STATE_ORDER}>
          {(state) => (
            <Show when={groups()[state].length > 0}>
              <box flexDirection="column" paddingBottom={1}>
                <FoldSection title={labels()[state]} count={groups()[state].length} theme={props.theme}>
                  <For each={groups()[state]}>
                    {(agent) => (
                      <box flexDirection="column" paddingLeft={1} paddingTop={1}>
                        <text wrapMode="none">
                          <span style={{ fg: stateColor(agent.state, props.theme) }}>{icons.bullet}</span>
                          <span style={{ fg: props.theme.text }}> {agent.label}</span>
                          <span style={{ fg: props.theme.textMuted }}>
                            {" · "}
                            {duration(agent.idleMs)}
                            {agent.waitingReason ? ` · ${agent.waitingReason}` : ""}
                          </span>
                        </text>
                        <Show when={props.onNudge && props.onHandoff}>
                          <box flexDirection="row" gap={1}>
                            <text fg={props.theme.warning} onMouseDown={() => props.onNudge?.(agent.id)}>
                              [{labels().nudge}]
                            </text>
                            <text fg={props.theme.info} onMouseDown={() => props.onHandoff?.(agent.id)}>
                              [{labels().handoff}]
                            </text>
                          </box>
                        </Show>
                      </box>
                    )}
                  </For>
                </FoldSection>
              </box>
            </Show>
          )}
        </For>
      </Show>
    </box>
  )
}

type SyncSnapshot = {
  session: ReadonlyArray<{ id: string; title?: string; parentID?: string }>
  session_status?: Record<string, { type?: string } | undefined>
  message: Record<string, ReadonlyArray<{ id: string }> | undefined>
  part: Record<string, ReadonlyArray<any> | undefined>
  permission?: Record<string, ReadonlyArray<unknown> | undefined>
  question?: Record<string, ReadonlyArray<unknown> | undefined>
  session_diff?: Record<
    string,
    ReadonlyArray<{ file?: string; patch?: string; additions?: number; deletions?: number }> | undefined
  >
  todo?: Record<string, ReadonlyArray<{ content?: string; status?: string }> | undefined>
  config?: { progress?: { stall_ms?: number | null; loop_repeats?: number | null; loop_window_ms?: number | null } }
}

/** Build snapshots for sessions that are actually doing something. */
export function sessionSnapshots(data: SyncSnapshot): SessionProgressSnapshot[] {
  const snapshots: SessionProgressSnapshot[] = []
  for (const session of data.session) {
    const status = data.session_status?.[session.id]?.type ?? "idle"
    const permissions = data.permission?.[session.id]?.length ?? 0
    const questions = data.question?.[session.id]?.length ?? 0
    const messages = data.message[session.id] ?? []
    const parts: Record<string, ReadonlyArray<any> | undefined> = {}
    let running = false
    for (const message of messages) {
      const messageParts = data.part[message.id] ?? []
      parts[message.id] = messageParts
      if (!running && messageParts.some((part) => part?.type === "tool" && part?.state?.status === "running")) {
        running = true
      }
    }
    if (status === "idle" && permissions === 0 && questions === 0 && !running) continue
    snapshots.push({
      id: session.id,
      label: session.title ?? session.id,
      status,
      messages,
      parts,
      permissions,
      questions,
      diff: data.session_diff?.[session.id] ?? [],
      todos: data.todo?.[session.id] ?? [],
    })
  }
  return snapshots
}

/** The live sidebar tab: sync store → detector → problems rows. */
export function ProblemsTab() {
  const sync = useSync()
  const { theme } = useTheme()
  const project = useProject()
  const toast = useToast()
  const t = useI18n()
  const [now, setNow] = createSignal(Date.now())

  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(timer))
  })

  const config = createMemo(() => {
    try {
      return resolveProgressConfig((sync.data.config as SyncSnapshot["config"])?.progress)
    } catch {
      return resolveProgressConfig()
    }
  })
  const source = createMemo(() => new SessionProgressSource(new ProgressDetector({ config: config() })))
  const agents = createMemo(() => source().update(sessionSnapshots(sync.data as unknown as SyncSnapshot), now()))

  const labels = createMemo<ProblemsLabels>(() => ({
    working: t("problems.working"),
    waiting: t("problems.waiting"),
    stalled: t("problems.stalled"),
    loop: t("problems.loop"),
    zombie: t("problems.zombie"),
    nudge: t("problems.nudge"),
    handoff: t("problems.handoff"),
    empty: t("problems.empty"),
  }))

  async function nudge(agentID: string) {
    const agent = agents().find((item) => item.id === agentID)
    if (!agent) return
    try {
      await nudgeAgent({
        teamID: agent.teamID ?? agent.id,
        to: agent.id,
        content: t("problems.nudgeMessage", { agent: agent.label }),
      })
      toast.show({ variant: "success", message: t("problems.nudgeSent", { agent: agent.label }) })
    } catch (error) {
      toast.show({ variant: "error", title: t("problems.nudgeFailed"), message: errorMessage(error) })
    }
  }

  async function handoff(agentID: string) {
    const agent = agents().find((item) => item.id === agentID)
    const directory = project.instance.directory()
    if (!agent || !directory) return
    try {
      const result = await handoffAgent({
        directory,
        sessionID: agent.id,
        summary: t("problems.handoffSummary", { agent: agent.label }),
        state: {
          agent_id: agent.id,
          state: agent.state,
          idle_ms: agent.idleMs,
          waiting_reason: agent.waitingReason ?? null,
        },
      })
      if (!result.ok) {
        toast.show({ variant: "error", title: t("problems.handoffFailed"), message: result.error.message })
        return
      }
      toast.show({ variant: "success", message: t("problems.handoffSaved", { agent: agent.label }) })
    } catch (error) {
      toast.show({ variant: "error", title: t("problems.handoffFailed"), message: errorMessage(error) })
    }
  }

  return (
    <ProblemsView
      agents={agents()}
      theme={{
        text: theme.text,
        textMuted: theme.textMuted,
        error: theme.error,
        warning: theme.warning,
        success: theme.success,
        info: theme.info,
      }}
      labels={labels()}
      onNudge={(id) => void nudge(id)}
      onHandoff={(id) => void handoff(id)}
    />
  )
}
