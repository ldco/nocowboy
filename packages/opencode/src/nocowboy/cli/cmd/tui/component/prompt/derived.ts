/**
 * Values the prompt chrome derives from the session state: border highlight,
 * the fading model line, the placeholder, the workspace label, the spinner and
 * the stall narrowing. Pure derivations, no side effects.
 */

import { createMemo } from "solid-js"
import { createFadeIn } from "@tui/util/signal"
import { tint } from "@tui/context/theme"
import { createColors, createFrames } from "@tui/ui/spinner"
import type { WorkspaceStatus } from "@/nocowboy/cli/cmd/tui/component/workspace-label"
import type { WorkspaceSelection } from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-create"
import type { PromptProps } from "./props"

type Theme = ReturnType<typeof import("@tui/context/theme").useTheme>
type Local = ReturnType<typeof import("@tui/context/local").useLocal>
type Project = ReturnType<typeof import("@tui/context/project").useProject>
type Translate = typeof import("@tui/context/i18n").t
type DisplayAgent = { displayName?: string; name?: string } | undefined
type SessionStatus = { type: string; stall?: unknown }

export function createPromptDerived(ctx: {
  props: PromptProps
  store: { mode: "normal" | "shell"; placeholder: number }
  theme: Theme["theme"]
  local: Local
  project: Project
  leader: () => boolean
  displayAgent: () => DisplayAgent
  animationsEnabled: () => boolean
  list: () => string[]
  shell: () => string[]
  status: () => SessionStatus
  systemMessageWidth: () => number
  workspaceSelection: () => WorkspaceSelection | undefined
  defaultWorkspaceID: () => string | undefined
  workspaceCreating: () => boolean
  t: Translate
}) {
  const {
    props,
    store,
    theme,
    local,
    project,
    leader,
    displayAgent,
    animationsEnabled,
    list,
    shell,
    status,
    systemMessageWidth,
    workspaceSelection,
    defaultWorkspaceID,
    workspaceCreating,
  } = ctx

  const highlight = createMemo(() => {
    if (leader()) return theme.border
    if (store.mode === "shell") return theme.primary
    const agent = displayAgent()
    if (!agent) return theme.border
    return local.agent.color(agent.name ?? "")
  })

  const showVariant = createMemo(() => {
    const variants = local.model.variant.list()
    if (variants.length === 0) return false
    const current = local.model.variant.current()
    return !!current
  })

  const agentMetaAlpha = createFadeIn(() => !!displayAgent(), animationsEnabled)
  const modelMetaAlpha = createFadeIn(() => !!displayAgent() && store.mode === "normal", animationsEnabled)
  const variantMetaAlpha = createFadeIn(
    () => !!displayAgent() && store.mode === "normal" && showVariant(),
    animationsEnabled,
  )
  const borderHighlight = createMemo(() => tint(theme.border, highlight(), agentMetaAlpha()))

  const placeholderText = createMemo(() => {
    if (props.showPlaceholder === false) return undefined
    if (store.mode === "shell") {
      if (!shell().length) return undefined
      const example = shell()[store.placeholder % shell().length]
      return `Run a command... "${example}"`
    }
    if (!list().length) return undefined
    return `Ask anything... "${list()[store.placeholder % list().length]}"`
  })

  const workspaceLabel = createMemo<
    | { type: "new"; workspaceType: string }
    | { type: "existing"; workspaceType: string; workspaceName: string; status?: WorkspaceStatus }
    | undefined
  >(() => {
    const selected = workspaceSelection()
    if (!selected) {
      const workspaceID = defaultWorkspaceID()
      if (props.sessionID || !workspaceID) return
      const workspace = project.workspace.get(workspaceID)
      return {
        type: "existing",
        workspaceType: workspace?.type ?? "unknown",
        workspaceName: workspace?.name ?? workspaceID,
        status: project.workspace.status(workspaceID) ?? "error",
      }
    }
    if (selected.type === "none") return
    if (props.sessionID && !workspaceCreating()) return
    if (selected.type === "new") {
      return {
        type: "new",
        workspaceType: selected.workspaceType,
      }
    }
    return {
      type: "existing",
      workspaceType: selected.workspaceType,
      workspaceName: selected.workspaceName,
      status: selected.type === "existing" ? "connected" : undefined,
    }
  })

  const spinnerDef = createMemo(() => {
    const agent = displayAgent()
    const color = agent ? local.agent.color(agent.name ?? "") : theme.border
    return {
      frames: createFrames({
        color,
        style: "blocks",
        inactiveFactor: 0.6,
        // enableFading: false,
        minAlpha: 0.3,
      }),
      color: createColors({
        color,
        style: "blocks",
        inactiveFactor: 0.6,
        // enableFading: false,
        minAlpha: 0.3,
      }),
    }
  })

  // The message cell no longer reserves room for a spinner, a «Думаю…»/«Работа…»
  // lead or a retry/ESC tail: those moved to the token row. Cutting the string
  // to the full remaining width (instead of relying on native `truncate`, which
  // keeps a tail and emits "...") is what guarantees the «…» ending.
  const systemTextWidth = createMemo(() => systemMessageWidth())
  // `status()` is a call, so TypeScript cannot narrow a second access to
  // `.stall`. This memo is the narrowing point for the stall `<Match>`.
  const hasStall = createMemo(() => {
    const s = status()
    return s.type === "busy" && Boolean(s.stall)
  })

  return {
    highlight,
    showVariant,
    agentMetaAlpha,
    modelMetaAlpha,
    variantMetaAlpha,
    borderHighlight,
    placeholderText,
    workspaceLabel,
    spinnerDef,
    systemTextWidth,
    hasStall,
  }
}
