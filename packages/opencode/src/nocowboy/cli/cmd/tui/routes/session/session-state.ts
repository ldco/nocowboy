/**
 * Everything the transcript reads and toggles: the collapsed-row bookkeeping,
 * the persisted view switches, the sidebar geometry and the provider index.
 * One factory keeps the route component down to composition and markup.
 */

import { createEffect, createMemo, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { useTerminalDimensions } from "@opentui/solid"
import { useKV } from "@tui/context/kv"
import { useThinkingMode } from "@tui/context/thinking"
import {
  SIDEBAR_DIVIDER_WIDTH,
  sidebarOpen as globalSidebarOpen,
  sidebarWidth,
  useSidebarResize,
} from "@/nocowboy/cli/cmd/tui/context/sidebar-state"
import { useTuiConfig } from "@tui/context/tui-config"
import { getScrollAcceleration } from "@tui/util/scroll"
import * as Model from "@tui/util/model"
import type { useSync } from "@tui/context/sync"
import type { SessionRoute } from "@tui/context/route"
import type { Message, Session } from "@nocowboy/sdk/v2"

export type SessionStateInput = {
  route: SessionRoute
  sync: ReturnType<typeof useSync>
  kv: ReturnType<typeof useKV>
  tuiConfig: ReturnType<typeof useTuiConfig>
  session: () => Session | undefined
  messages: () => Message[]
}

/** Persisted view switches: every toggle the user expects to survive a restart. */
function createViewSwitches(input: SessionStateInput) {
  const [sidebar, setSidebar] = input.kv.signal<"auto" | "hide">("sidebar", "hide")
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [conceal, setConceal] = createSignal(true)
  const thinking = useThinkingMode()
  const thinkingMode = thinking.mode
  const [timestamps, setTimestamps] = input.kv.signal<"hide" | "show">("timestamps", "hide")
  const [showDetails, setShowDetails] = input.kv.signal("tool_details_visibility", true)
  const [showAssistantMetadata, setShowAssistantMetadata] = input.kv.signal("assistant_metadata_visibility", true)
  const [showScrollbar, setShowScrollbar] = input.kv.signal("scrollbar_visible", false)
  const [diffWrapMode] = input.kv.signal<"word" | "none">("diff_wrap_mode", "word")
  const [animationsEnabled, setAnimationsEnabled] = input.kv.signal("animations_enabled", true)
  const [showGenericToolOutput, setShowGenericToolOutput] = input.kv.signal("generic_tool_output_visibility", false)

  return {
    sidebar,
    setSidebar,
    conceal,
    setConceal,
    thinking,
    thinkingMode,
    timestamps,
    setTimestamps,
    showDetails,
    setShowDetails,
    showAssistantMetadata,
    setShowAssistantMetadata,
    showScrollbar,
    setShowScrollbar,
    diffWrapMode,
    animationsEnabled,
    setAnimationsEnabled,
    showGenericToolOutput,
    setShowGenericToolOutput,
  }
}

/** Geometry that depends on the terminal width and the sidebar state. */
function createLayout(
  input: SessionStateInput,
  view: ReturnType<typeof createViewSwitches>,
  dimensions: ReturnType<typeof useTerminalDimensions>,
  sidebarOpen: () => boolean,
) {
  const wide = createMemo(() => dimensions().width > 120)
  const sidebarVisible = createMemo(() => {
    if (input.session()?.parentID) return false
    if (sidebarOpen()) return true
    if (globalSidebarOpen()) return true
    if (view.sidebar() === "auto" && wide()) return false
    return false
  })
  const showTimestamps = createMemo(() => view.timestamps() === "show")
  const resize = useSidebarResize(() => dimensions().width)
  // The sidebar (and, in wide mode, its 1-column divider) consumes real layout
  // columns; the transcript wraps to what is actually left of it.
  const contentWidth = createMemo(() => {
    if (!sidebarVisible()) return dimensions().width - 4
    const divider = wide() ? SIDEBAR_DIVIDER_WIDTH : 0
    return dimensions().width - sidebarWidth() - divider - 4
  })
  const providers = createMemo(() => Model.index(input.sync.data.provider))
  const scrollAcceleration = createMemo(() => getScrollAcceleration(input.tuiConfig))

  return { wide, sidebarVisible, showTimestamps, resize, contentWidth, providers, scrollAcceleration }
}

export function createSessionState(input: SessionStateInput) {
  const [collapsed, setCollapsed] = createStore<Record<string, boolean>>({})
  const msgCount = createMemo(() => input.messages().length)

  createEffect(() => {
    msgCount()
    const msgs = input.messages()
    const lastUserIdx = msgs.findLastIndex((m) => m.role === "user")
    if (lastUserIdx < 0) return
    for (let i = 0; i < msgs.length; i++) {
      if (msgs[i].role === "assistant" && i < lastUserIdx) {
        const t = msgs[i].time
        if ("completed" in t && t.completed) setCollapsed(msgs[i].id, true)
      }
    }
  })

  const dimensions = useTerminalDimensions()
  const view = createViewSwitches(input)
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const layout = createLayout(input, view, dimensions, sidebarOpen)

  return {
    collapsed,
    setCollapsed,
    msgCount,
    dimensions,
    sidebarOpen,
    setSidebarOpen,
    showThinking: createMemo(() => true),
    ...view,
    ...layout,
  }
}
