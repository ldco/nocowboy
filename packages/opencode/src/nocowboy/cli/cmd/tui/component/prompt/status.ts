/**
 * The prompt's live activity: session status, the "is the agent working" memo
 * and the run status label.
 *
 * A turn can be live while the server still reports the session idle: a
 * subagent runs under a child session and its task tool part stays `running` in
 * the parent until the child settles. The input area must not look frozen in
 * that state, so "working" derives from the message/tool state as well as from
 * the status event.
 */

import { createMemo } from "solid-js"
import { activeAgent } from "./active-agent"
import { runStatusKey } from "./run-status"
import type { PromptProps } from "./props"

type Sync = ReturnType<typeof import("@tui/context/sync").useSync>
type Local = ReturnType<typeof import("@tui/context/local").useLocal>
type Translate = typeof import("@tui/context/i18n").t

export function createPromptStatus(ctx: { props: PromptProps; sync: Sync; local: Local; t: Translate }) {
  const { props, sync, local, t } = ctx

  const status = createMemo(() => sync.data.session_status?.[props.sessionID ?? ""] ?? { type: "idle" })
  // A turn can be live while the server still reports the session idle: a
  // subagent (`Reviewer Task…`) runs under a child session, and a task tool
  // part stays `running` in the parent until the child settles. The input area
  // must not look frozen in that state, so "working" is derived from the
  // message/tool state as well as from the status event.
  const runningTool = (sessionID: string): string | undefined => {
    const messages = sync.data.message[sessionID] ?? []
    // Only the newest assistant message can still be live. An old message with
    // a stale `running` part must not pin the spinner forever.
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!
      if (message.role !== "assistant") continue
      for (const part of sync.data.part[message.id] ?? []) {
        if (part.type !== "tool") continue
        const state = part.state as { status?: string } | undefined
        if (state?.status === "running" || state?.status === "pending") return part.tool
      }
      return undefined
    }
    return undefined
  }
  const hasRunningTool = (sessionID: string) => runningTool(sessionID) !== undefined
  const sessionIsWorking = (sessionID: string) => {
    const current = sync.data.session_status?.[sessionID]
    if (current?.type === "busy" || current?.type === "retry") return true
    if (hasRunningTool(sessionID)) return true
    const messages = sync.data.message[sessionID] ?? []
    const last = messages.at(-1)
    if (last?.role === "assistant" && !last.time?.completed) return true
    for (const child of sync.data.session) {
      if (child.parentID !== sessionID) continue
      const childStatus = sync.data.session_status?.[child.id]
      if (childStatus?.type === "busy" || childStatus?.type === "retry") return true
      if (hasRunningTool(child.id)) return true
    }
    return false
  }
  const working = createMemo(() => (props.sessionID ? sessionIsWorking(props.sessionID) : false))
  // The status text follows the actual activity: running child sessions mean
  // agents are working, a write/edit tool means the agent is writing, and the
  // remaining busy/retry states keep the generic thinking/working wording.
  const busyChildren = createMemo(() => {
    const parent = props.sessionID
    if (!parent) return 0
    let count = 0
    for (const child of sync.data.session) {
      if (child.parentID !== parent) continue
      const childStatus = sync.data.session_status?.[child.id]
      if (childStatus?.type === "busy" || childStatus?.type === "retry") {
        count++
        continue
      }
      if (hasRunningTool(child.id)) count++
    }
    return count
  })
  const runStatus = createMemo(() => {
    const current = status()
    const key = runStatusKey({
      statusType: current.type === "offline" ? "idle" : current.type,
      runningTool: props.sessionID ? runningTool(props.sessionID) : undefined,
      busyChildren: busyChildren(),
    })
    return key ? t(key) : ""
  })
  // nocowboy_change: the indicator shows who is running NOW, not the value the
  // user picked before the turn. A `#route:` handoff switches the agent on the
  // server without touching the manual selection, so the only live signal is
  // the agent recorded on the newest message. When the session is idle
  // `activeAgent` returns undefined and we fall back to the Tab selection.
  const liveAgent = createMemo(() => {
    if (!props.sessionID) return undefined
    return activeAgent({
      status: status(),
      messages: sync.data.message[props.sessionID] ?? [],
    })
  })
  const displayAgent = createMemo(() => {
    const live = liveAgent()
    if (!live) return local.agent.current()
    // Prefer the configured agent so a custom displayName/color still applies;
    // a routed name that is not in the synced list still renders correctly.
    return sync.data.agent.find((x) => x.name === live) ?? { name: live, displayName: undefined }
  })
  return { status, working, runStatus, displayAgent }
}
