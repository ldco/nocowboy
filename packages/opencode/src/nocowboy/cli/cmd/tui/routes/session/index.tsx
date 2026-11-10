import {
  batch,
  createContext,
  createEffect,
  createMemo,
  onCleanup,
  createSignal,
  For,
  Match,
  on,
  onMount,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js"
import { createStore } from "solid-js/store"
import { Dynamic } from "solid-js/web"
import path from "path"
import { useRoute, useRouteData } from "@tui/context/route"
import { useProject } from "@tui/context/project"
import { useSync } from "@tui/context/sync"
import { dueRefetches, visibleTrimmedIDs } from "@tui/context/part-window"
import { useEvent } from "@tui/context/event"
import { SplitBorder } from "@tui/component/border"
import { MessageID, PartID } from "@/session/schema"
import { Spinner } from "@tui/component/spinner"
import { selectedForeground, useTheme } from "@tui/context/theme"
import { BoxRenderable, CliRenderEvents, ScrollBoxRenderable, addDefaultParsers, TextAttributes, RGBA } from "@opentui/core"
import type { KeyEvent } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { Prompt, type PromptRef } from "@/nocowboy/cli/cmd/tui/component/prompt"
import type { AssistantMessage, Message, Part, Provider, ToolPart, UserMessage, TextPart, ReasoningPart } from "@nocowboy/sdk/v2"
import * as Log from "@nocowboy/core/util/log"
import { useLocal } from "@tui/context/local"
import { Locale } from "@/util/locale"
import type { Tool } from "@/tool/tool"
import type { ReadTool } from "@/tool/read"
import type { WriteTool } from "@/tool/write"
import { ShellTool } from "@/tool/shell"
import { ShellID } from "@/tool/shell/id"
import type { GlobTool } from "@/tool/glob"
import { TodoWriteTool } from "@/tool/todo"
import type { GrepTool } from "@/tool/grep"
import type { EditTool } from "@/tool/edit"
import type { ApplyPatchTool } from "@/tool/apply_patch"
import type { WebFetchTool } from "@/tool/webfetch"
import { webSearchProviderLabel, type WebSearchTool } from "@/tool/websearch"
import type { TaskTool } from "@/tool/task"
import type { QuestionTool } from "@/tool/question"
import type { SkillTool } from "@/tool/skill"
import type { BackgroundProcessTool } from "@/nocowboy/tool/background-process"
import type { SemanticSearchTool } from "@/nocowboy/tool/semantic-search"
import { useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import { useSDK } from "@tui/context/sdk"
import { useEditorContext } from "@tui/context/editor"
import { t } from "@tui/context/i18n"
import type { DialogContext } from "@tui/ui/dialog"
import { useDialog } from "@tui/ui/dialog"
import { TodoItem } from "@/nocowboy/cli/cmd/tui/component/todo-item"
import { DialogMessage } from "@/nocowboy/cli/cmd/tui/routes/session/dialog-message"
import type { PromptInfo } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import { ErrorBlock } from "@/nocowboy/components/error-display"
import { useWorktreeProgress, useOperationProgress } from "@/nocowboy/components/worktree-progress"
import { icons } from "@/nocowboy/icons"
import { VoiceButton } from "@/nocowboy/components/voice-button"
import { NocowboyToolbar } from "@/nocowboy/components/prompt-toolbar"
import { PasteButton } from "@/nocowboy/components/paste-button"
import { AttachButton } from "@/nocowboy/components/attach-button"
import { PromptResetButton, PromptSubmitButton } from "@/nocowboy/components/prompt-actions"
// BalanceIndicator — перенесён в Info tab (sidebar/context.tsx)
import { DialogTimeline } from "@/nocowboy/cli/cmd/tui/routes/session/dialog-timeline"
import { DialogForkFromTimeline } from "@/nocowboy/cli/cmd/tui/routes/session/dialog-fork-from-timeline"
import { DialogSessionRename } from "@/nocowboy/cli/cmd/tui/component/dialog-session-rename"
import { Sidebar, SidebarDivider } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { SubagentFooter } from "@/nocowboy/cli/cmd/tui/routes/session/subagent-footer"
import { LANGUAGE_EXTENSIONS } from "@/lsp/language"
import parsers from "../../../../../../../parsers-config.ts"
import * as Clipboard from "@tui/util/clipboard"
import { errorMessage } from "@/util/error"
import { Toast, useToast } from "@tui/ui/toast"
import { useKV } from "@tui/context/kv"
import * as Editor from "@tui/util/editor"
import stripAnsi from "strip-ansi"
import { usePromptRef } from "@tui/context/prompt"
import { useExit } from "@tui/context/exit"
import { Filesystem } from "@/util/filesystem"
import { PermissionPrompt } from "@/nocowboy/cli/cmd/tui/routes/session/permission"
import { QuestionPrompt } from "@/nocowboy/cli/cmd/tui/routes/session/question"
import { Suggest } from "@/nocowboy/suggestion/tui/render"
import { SuggestPrompt } from "@/nocowboy/suggestion/tui/prompt"
import { NetworkPrompt } from "@/nocowboy/cli/cmd/tui/routes/session/network"
import { DialogExportOptions } from "@tui/ui/dialog-export-options"
import * as Model from "@tui/util/model"
import { formatTranscript } from "@tui/util/transcript"
import { UI } from "@/cli/ui.ts"
import { useTuiConfig } from "@tui/context/tui-config"
import {
  SIDEBAR_DIVIDER_WIDTH,
  sidebarOpen as globalSidebarOpen,
  sidebarWidth,
  useSidebarResize,
} from "@/nocowboy/cli/cmd/tui/context/sidebar-state"
import { splitDiffHunks } from "@/nocowboy/tui/diff"
import { session as banner } from "@/nocowboy/cli/logo"

import { formatMarkdownTables, linkifyMarkdown } from "@tui/util/markdown"
import { submitFeedback } from "@/nocowboy/cli/cmd/tui/feedback"
import { nextThinkingMode, reasoningTitle, useThinkingMode, type ThinkingMode } from "@tui/context/thinking"
import { getScrollAcceleration } from "@tui/util/scroll"
import { TuiPluginRuntime } from "@tui/plugin/runtime"
import { DialogRetryAction } from "@/nocowboy/cli/cmd/tui/component/dialog-retry-action"
import { SessionRetry } from "@/session/retry"
import { getRevertDiffFiles } from "@tui/util/revert-diff"
import { useCommandPalette } from "@tui/context/command-palette"
import { useBindings, useCommandShortcut } from "@tui/keymap"
import { PathFormatterProvider, usePathFormatter } from "@tui/context/path-format"

addDefaultParsers(parsers.parsers)

const GO_UPSELL_FREE_TIER_LAST_SEEN_AT = "go_upsell_last_seen_at"
const GO_UPSELL_FREE_TIER_DONT_SHOW = "go_upsell_dont_show"
const GO_UPSELL_ACCOUNT_RATE_LIMIT_LAST_SEEN_AT = "go_upsell_account_rate_limit_last_seen_at"
const GO_UPSELL_ACCOUNT_RATE_LIMIT_DONT_SHOW = "go_upsell_account_rate_limit_dont_show"
const GO_UPSELL_WINDOW = 86_400_000 // 24 hrs
const GO_UPSELL_PROVIDERS = new Set(["nocowboy", "nocowboy-go"])

function goUpsellKeys(action: SessionRetry.Retryable["action"]) {
  if (!action) return
  if (!GO_UPSELL_PROVIDERS.has(action.provider)) return
  if (action.reason === "free_tier_limit") {
    return {
      lastSeenAt: GO_UPSELL_FREE_TIER_LAST_SEEN_AT,
      dontShow: GO_UPSELL_FREE_TIER_DONT_SHOW,
    }
  }
  if (action.reason === "account_rate_limit") {
    return {
      lastSeenAt: GO_UPSELL_ACCOUNT_RATE_LIMIT_LAST_SEEN_AT,
      dontShow: GO_UPSELL_ACCOUNT_RATE_LIMIT_DONT_SHOW,
    }
  }
}

const sessionBindingCommands = [
  "session.share",
  "session.rename",
  "session.timeline",
  "session.fork",
  "session.compact",
  "session.unshare",
  "session.undo",
  "session.redo",
  "session.sidebar.toggle",
  "session.toggle.conceal",
  "session.toggle.timestamps",
  "session.toggle.thinking",
  "session.toggle.actions",
  "session.toggle.scrollbar",
  "session.toggle.generic_tool_output",
  "session.page.up",
  "session.page.down",
  "session.line.up",
  "session.line.down",
  "session.half.page.up",
  "session.half.page.down",
  "session.first",
  "session.last",
  "session.messages_last_user",
  "session.message.next",
  "session.message.previous",
  "messages.copy",
  "messages.feedback.up",
  "messages.feedback.down",
  "session.copy",
  "session.export",
  "session.child.first",
  "session.parent",
  "session.child.next",
  "session.child.previous",
] as const

const context = createContext<{
  width: number
  sessionID: string
  conceal: () => boolean
  thinkingMode: () => ThinkingMode
  showThinking: () => boolean
  showTimestamps: () => boolean
  showDetails: () => boolean
  showGenericToolOutput: () => boolean
  diffWrapMode: () => "word" | "none"
  providers: () => ReadonlyMap<string, Provider>
  sync: ReturnType<typeof useSync>
  tui: ReturnType<typeof useTuiConfig>
}>()

function use() {
  const ctx = useContext(context)
  if (!ctx) throw new Error("useContext must be used within a Session component")
  return ctx
}

export function Session() {
  const route = useRouteData("session")
  if (route.type !== "session") throw new Error("Expected session route")
  const { navigate } = useRoute()
  const sync = useSync()
  const event = useEvent()
  const project = useProject()
  const tuiConfig = useTuiConfig()
  const kv = useKV()
  const { theme } = useTheme()
  const promptRef = usePromptRef()
  const session = createMemo(() => route.sessionID ? sync.session.get(route.sessionID) : undefined)
  const children = createMemo(() => {
    const parentID = session()?.parentID ?? session()?.id
    return sync.data.session
      .filter((x) => x.parentID === parentID || x.id === parentID)
      .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  })
  const messages = createMemo(() => sync.data.message[route.sessionID] ?? [])
  const permissions = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.permission[x.id] ?? [])
  })
  const questions = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.question[x.id] ?? [])
  })
  const suggestions = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.suggestion[x.id] ?? [])
  })
  const network = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.network[x.id] ?? [])
  })
  const blockingQuestions = createMemo(() => questions().filter((q) => q.blocking !== false))
  const nonBlockingQuestions = createMemo(() => questions().filter((q) => q.blocking === false))
  const question = createMemo(() => blockingQuestions()[0] ?? nonBlockingQuestions()[0])
  const blockingSuggestions = createMemo(() => suggestions().filter((s) => s.blocking !== false))
  const blockingSuggestion = createMemo(() => blockingSuggestions()[0])
  const visible = createMemo(
    () =>
      !session()?.parentID &&
      permissions().length === 0 &&
      blockingQuestions().length === 0 &&
      blockingSuggestions().length === 0 &&
      network().length === 0,
  )
  const networkVisible = createMemo(
    () =>
      permissions().length === 0 &&
      blockingQuestions().length === 0 &&
      blockingSuggestions().length === 0 &&
      network().length > 0,
  )
  const disabled = createMemo(
    () =>
      permissions().length > 0 ||
      blockingQuestions().length > 0 ||
      blockingSuggestions().length > 0 ||
      network().length > 0,
  )

  const pending = createMemo(() => {
    return messages().findLast((x) => x.role === "assistant" && !('completed' in x.time && x.time.completed))?.id
  })

  const lastAssistant = createMemo(() => {
    return messages().findLast((x) => x.role === "assistant")
  })

  const [collapsed, setCollapsed] = createStore<Record<string, boolean>>({})
  const msgCount = createMemo(() => messages().length)

  createEffect(() => {
    msgCount()
    const msgs = messages()
    const lastUserIdx = msgs.findLastIndex((m) => m.role === "user")
    if (lastUserIdx < 0) return
    for (let i = 0; i < msgs.length; i++) {
      if (msgs[i].role === "assistant" && i < lastUserIdx) {
        const t = msgs[i].time
        if ('completed' in t && t.completed) setCollapsed(msgs[i].id, true)
      }
    }
  })

  const dimensions = useTerminalDimensions()
  const [sidebar, setSidebar] = kv.signal<"auto" | "hide">("sidebar", "hide")
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [conceal, setConceal] = createSignal(true)
  const thinking = useThinkingMode()
  const thinkingMode = thinking.mode
  const showThinking = createMemo(() => true)
  const [timestamps, setTimestamps] = kv.signal<"hide" | "show">("timestamps", "hide")
  const [showDetails, setShowDetails] = kv.signal("tool_details_visibility", true)
  const [showAssistantMetadata, _setShowAssistantMetadata] = kv.signal("assistant_metadata_visibility", true)
  const [showScrollbar, setShowScrollbar] = kv.signal("scrollbar_visible", false)
  const [diffWrapMode] = kv.signal<"word" | "none">("diff_wrap_mode", "word")
  const [_animationsEnabled, _setAnimationsEnabled] = kv.signal("animations_enabled", true)
  const [showGenericToolOutput, setShowGenericToolOutput] = kv.signal("generic_tool_output_visibility", false)

  const wide = createMemo(() => dimensions().width > 120)
  const sidebarVisible = createMemo(() => {
    if (session()?.parentID) return false
    if (sidebarOpen()) return true
    if (globalSidebarOpen()) return true
    if (sidebar() === "auto" && wide()) return false
    return false
  })
  const showTimestamps = createMemo(() => timestamps() === "show")
  const resize = useSidebarResize(() => dimensions().width)
  let resizeRow: any
  // The sidebar (and, in wide mode, its 1-column divider) consumes real layout
  // columns; the transcript wraps to what is actually left of it.
  const contentWidth = createMemo(() => {
    if (!sidebarVisible()) return dimensions().width - 4
    const divider = wide() ? SIDEBAR_DIVIDER_WIDTH : 0
    return dimensions().width - sidebarWidth() - divider - 4
  })
  const providers = createMemo(() => Model.index(sync.data.provider))

  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const toast = useToast()
  const sdk = useSDK()
  const editor = useEditorContext()

  function processGroup(sessionID: string) {
    const info = sync.session.get(sessionID)
    return info?.parentID ?? info?.id ?? sessionID
  }

  function processSessions(sessionID: string) {
    const group = processGroup(sessionID)
    const ids = new Set([sessionID, group])
    for (const item of sync.data.session) {
      if (item.id === group || item.parentID === group) ids.add(item.id)
    }
    return Array.from(ids)
  }

  function stopProcesses(sessionID: string) {
    const workspace = project.workspace.current()
    for (const id of processSessions(sessionID)) {
      void sdk.client.backgroundProcess.stopSession({ sessionID: id, workspace }).catch((err) => {
        Log.Default.warn("failed to stop session background processes", { sessionID: id, err })
      })
    }
  }

  let processSessionID = route.sessionID
  createEffect(() => {
    const next = route.sessionID
    if (processSessionID === next) return
    const prev = processSessionID
    processSessionID = next
    if (processGroup(prev) === processGroup(next)) return
    stopProcesses(prev)
  })
  onCleanup(() => {
    stopProcesses(processSessionID)
  })

  createEffect(() => {
    const sessionID = route.sessionID
    void (async () => {
      const previousWorkspace = untrack(() => project.workspace.current())
      if (!sessionID || !sessionID.startsWith("ses")) return
      const result = await sdk.client.session.get({ sessionID }, { throwOnError: true })
      if (!result.data) {
        toast.show({
          message: t("session.notFound", { session: sessionID }),
          variant: "error",
          duration: 5000,
        })
        navigate({ type: "home" })
        return
      }

      if (result.data.workspaceID !== previousWorkspace) {
        project.workspace.set(result.data.workspaceID)

        // Sync all the data for this workspace. Note that this
        // workspace may not exist anymore which is why this is not
        // fatal. If it doesn't we still want to show the session
        // (which will be non-interactive)
        try {
          await sync.bootstrap({ fatal: false })
        } catch { /* non-fatal: the session stays visible */ }
      }
      editor.reconnect(result.data.directory)
      if (sessionID) await sync.session.sync(sessionID)
      if (route.sessionID === sessionID && scroll) scroll.scrollBy(100_000)
    })().catch((error) => {
      if (route.sessionID !== sessionID) return
      toast.show({
        message: errorMessage(error),
        variant: "error",
        duration: 5000,
      })
      navigate({ type: "home" })
    })
  })

  let lastSwitch: string | undefined = undefined
  event.onSync("message.part.updated.1", (evt) => {
    const part = evt.data.part
    if (part.type !== "tool") return
    if (part.sessionID !== route.sessionID) return
    if (part.state.status !== "completed") return
    if (part.id === lastSwitch) return

    if (part.tool === "plan_enter") {
      local.agent.set("plan")
      lastSwitch = part.id
    }
  })

  let seeded = false
  let scroll: ScrollBoxRenderable
  let prompt: PromptRef | undefined
  const bind = (r: PromptRef | undefined) => {
    prompt = r
    promptRef.set(r)
    if (seeded || !route.prompt || !r) return
    seeded = true
    r.set(route.prompt)
  }
  const command = useCommandPalette()
  const dialog = useDialog()
  const renderer = useRenderer()

  event.on("session.status", (evt) => {
    if (evt.properties.sessionID !== route.sessionID) return
    if (evt.properties.status.type !== "retry") return
    if (!evt.properties.status.action) return
    if (dialog.stack.length > 0) return

    const keys = goUpsellKeys(evt.properties.status.action)
    if (!keys) return

    const seen = kv.get(keys.lastSeenAt)
    if (typeof seen === "number" && Date.now() - seen < GO_UPSELL_WINDOW) return

    if (kv.get(keys.dontShow)) return

    void DialogRetryAction.show(dialog, evt.properties.status.action).then((dontShowAgain) => {
      if (dontShowAgain) kv.set(keys.dontShow, true)
      kv.set(keys.lastSeenAt, Date.now())
    })
  })

  const exit = useExit()

  createEffect(() => {
    const title = Locale.truncate(session()?.title ?? "", 50)
    return exit.message.set(banner(title, session()?.id ?? "", UI.Style.TEXT_DIM).join("\n"))
  })

  const [exitPress, setExitPress] = createSignal(0)
  useBindings(() => ({
    enabled: Boolean(session()?.parentID),
    bindings: [
      {
        key: "ctrl+c",
        desc: "Exit application",
        group: "Session",
        cmd: ({ event }: CommandContext<BoxRenderable, KeyEvent>) => {
          event.preventDefault()
          event.stopPropagation()
          setExitPress(exitPress() + 1)
          setTimeout(() => setExitPress(0), 1000)
          if (exitPress() >= 2) void exit()
        },
      },
    ],
  }))

  // Helper: Find next visible message boundary in direction
  const findNextVisibleMessage = (direction: "next" | "prev"): string | null => {
    const children = scroll.getChildren()
    const messagesList = messages()
    const scrollTop = scroll.y

    // Get visible messages sorted by position, filtering for valid non-synthetic, non-ignored content
    const visibleMessages = children
      .filter((c) => {
        if (!c.id) return false
        const message = messagesList.find((m) => m.id === c.id)
        if (!message) return false

        // Check if message has valid non-synthetic, non-ignored text parts
        const parts = sync.data.part[message.id]
        if (!parts || !Array.isArray(parts)) return false

        return parts.some((part) => part && part.type === "text" && !part.synthetic && !part.ignored)
      })
      .sort((a, b) => a.y - b.y)

    if (visibleMessages.length === 0) return null

    if (direction === "next") {
      // Find first message below current position
      return visibleMessages.find((c) => c.y > scrollTop + 10)?.id ?? null
    }
    // Find last message above current position
    return [...visibleMessages].reverse().find((c) => c.y < scrollTop - 10)?.id ?? null
  }

  // Helper: Scroll to message in direction or fallback to page scroll
  const scrollToMessage = (direction: "next" | "prev", dialog: ReturnType<typeof useDialog>) => {
    const targetID = findNextVisibleMessage(direction)

    if (!targetID) {
      scroll.scrollBy(direction === "next" ? scroll.height : -scroll.height)
      dialog.clear()
      return
    }

    // Jumping to a message is exactly the "back into view" case: a trimmed
    // message would otherwise scroll into an empty row.
    void sync.parts.ensure(targetID)
    const child = scroll.getChildren().find((c) => c.id === targetID)
    if (child) scroll.scrollBy(child.y - scroll.y - 1)
    dialog.clear()
  }

  // ── Scroll-into-view refetch ─────────────────────────────────────────────
  // A trimmed row renders as a "load history" affordance. Scrolling it into
  // view is an explicit request for that row, so it refetches itself instead of
  // waiting for a click. The scan is pure (`visibleTrimmedIDs`), the frame
  // listener costs one integer compare while the viewport does not move, and
  // `dueRefetches` allows at most one request per id per retry window so a fast
  // scroll cannot stampede the server.
  const refetchAttempts = new Map<string, number>()
  let lastViewportTop = Number.NaN

  function refetchVisibleTrimmed() {
    if (!scroll || scroll.isDestroyed) return
    const ids = dueRefetches({
      ids: visibleTrimmedIDs({
        rows: scroll.getChildren(),
        viewportTop: scroll.y,
        viewportHeight: scroll.height,
        trimmed: sync.data.trimmed,
      }),
      attempts: refetchAttempts,
      now: Date.now(),
    })
    for (const id of ids) void sync.parts.ensure(id)
  }

  onMount(() => {
    // A frame is emitted after each render, so every scroll (wheel, keys,
    // scrollbar drag) is covered by one listener — opentui dispatches the wheel
    // through `onMouseEvent`, which a row-level handler would miss. The listener
    // does not force renders: the render loop stops when the view is static.
    const onFrame = () => {
      if (!scroll || scroll.isDestroyed) return
      const top = scroll.y
      if (top === lastViewportTop) return
      lastViewportTop = top
      refetchVisibleTrimmed()
    }
    renderer.on(CliRenderEvents.FRAME, onFrame)
    onCleanup(() => renderer.off(CliRenderEvents.FRAME, onFrame))
    onFrame()
  })

  function toBottom() {
    setTimeout(() => {
      if (!scroll || scroll.isDestroyed) return
      scroll.scrollTo(scroll.scrollHeight)
    }, 50)
  }

  const local = useLocal()

  function moveFirstChild() {
    if (children().length === 1) return
    const next = children().find((x) => !!x.parentID)
    if (next) {
      navigate({
        type: "session",
        sessionID: next.id,
      })
    }
  }

  function moveChild(direction: number) {
    if (children().length === 1) return

    const sessions = children().filter((x) => !!x.parentID)
    let next = sessions.findIndex((x) => x.id === session()?.id) - direction

    if (next >= sessions.length) next = 0
    if (next < 0) next = sessions.length - 1
    if (sessions[next]) {
      navigate({
        type: "session",
        sessionID: sessions[next].id,
      })
    }
  }

  function childSessionHandler(func: () => void) {
    return () => {
      if (!session()?.parentID || dialog.stack.length > 0) return
      func()
    }
  }

  const sessionCommandList = createMemo(() => [
    {
      title: session()?.share?.url ? "Copy share link" : "Share session",
      value: "session.share",
      suggested: route.type === "session",
      category: "Session",
      enabled: sync.data.config.share !== "disabled",
      slash: {
        name: "share",
      },
      run: async () => {
        const copy = (url: string) =>
          Clipboard.copy(url)
            .then(() => toast.show({ message: t("session.shareCopied"), variant: "success" }))
            .catch(() => toast.show({ message: t("session.shareCopyFailed"), variant: "error" }))
        const url = session()?.share?.url
        if (url) {
          await copy(url)
          dialog.clear()
          return
        }
        if (!kv.get("share_consent", false)) {
          const ok = await DialogConfirm.show(dialog, t("session.shareConsentTitle"), t("session.shareConsentBody"))
          if (ok !== true) return
          kv.set("share_consent", true)
        }
        await sdk.client.session
          .share({
            sessionID: route.sessionID,
          })
          .then((res) => copy(res.data!.share!.url))
          .catch((error) => {
            toast.show({
              message: error instanceof Error ? error.message : t("session.shareFailed"),
              variant: "error",
            })
          })
        dialog.clear()
      },
    },
    {
      title: "Rename session",
      value: "session.rename",
      category: "Session",
      slash: {
        name: "rename",
      },
      run: () => {
        dialog.replace(() => <DialogSessionRename session={route.sessionID} />)
      },
    },
    {
      title: "Jump to message",
      value: "session.timeline",
      category: "Session",
      slash: {
        name: "timeline",
      },
      run: () => {
        dialog.replace(() => (
          <DialogTimeline
            onMove={(messageID) => {
              const child = scroll.getChildren().find((child) => {
                return child.id === messageID
              })
              if (child) scroll.scrollBy(child.y - scroll.y - 1)
            }}
            sessionID={route.sessionID}
            setPrompt={(promptInfo) => prompt?.set(promptInfo)}
          />
        ))
      },
    },
    {
      title: "Fork session",
      value: "session.fork",
      category: "Session",
      slash: {
        name: "fork",
      },
      run: () => {
        dialog.replace(() => (
          <DialogForkFromTimeline
            onMove={(messageID) => {
              if (!messageID) return
              const child = scroll.getChildren().find((child) => {
                return child.id === messageID
              })
              if (child) scroll.scrollBy(child.y - scroll.y - 1)
            }}
            sessionID={route.sessionID}
          />
        ))
      },
    },
    {
      title: "Compact session",
      value: "session.compact",
      category: "Session",
      slash: {
        name: "compact",
        aliases: ["summarize"],
      },
      run: () => {
        const selectedModel = local.model.current()
        if (!selectedModel) {
          toast.show({
            variant: "warning",
            message: t("session.compactNoProvider"),
            duration: 3000,
          })
          return
        }
        void sdk.client.session.summarize({
          sessionID: route.sessionID,
          modelID: selectedModel.modelID,
          providerID: selectedModel.providerID,
        })
        dialog.clear()
      },
    },
    {
      title: "Unshare session",
      value: "session.unshare",
      category: "Session",
      enabled: !!session()?.share?.url,
      slash: {
        name: "unshare",
      },
      run: async () => {
        await sdk.client.session
          .unshare({
            sessionID: route.sessionID,
          })
          .then(() => toast.show({ message: t("session.unshared"), variant: "success" }))
          .catch((error) => {
            toast.show({
              message: error instanceof Error ? error.message : t("session.unshareFailed"),
              variant: "error",
            })
          })
        dialog.clear()
      },
    },
    {
      title: "Undo previous message",
      value: "session.undo",
      category: "Session",
      slash: {
        name: "undo",
      },
      run: async () => {
        const status = sync.data.session_status?.[route.sessionID]
        if (status?.type !== "idle") await sdk.client.session.abort({ sessionID: route.sessionID }).catch(() => {})
        const revert = session()?.revert?.messageID
        const message = messages().findLast((x) => (!revert || x.id < revert) && x.role === "user")
        if (!message) return
        void sdk.client.session
          .revert({
            sessionID: route.sessionID,
            messageID: message.id,
          })
          .then(() => {
            toBottom()
          })
        const parts = sync.data.part[message.id]
        prompt?.set(
          parts.reduce(
            (agg, part) => {
              if (part.type === "text") {
                if (!part.synthetic) agg.input += part.text
              }
              if (part.type === "file") agg.parts.push(part)
              return agg
            },
            { input: "", parts: [] as PromptInfo["parts"] },
          ),
        )
        dialog.clear()
      },
    },
    {
      title: "Redo",
      value: "session.redo",
      category: "Session",
      enabled: !!session()?.revert?.messageID,
      slash: {
        name: "redo",
      },
      run: () => {
        dialog.clear()
        const messageID = session()?.revert?.messageID
        if (!messageID) return
        const message = messages().find((x) => x.role === "user" && x.id > messageID)
        if (!message) {
          void sdk.client.session.unrevert({
            sessionID: route.sessionID,
          })
          prompt?.set({ input: "", parts: [] })
          return
        }
        void sdk.client.session.revert({
          sessionID: route.sessionID,
          messageID: message.id,
        })
      },
    },
    {
      title: sidebarVisible() ? "Hide sidebar" : "Show sidebar",
      value: "session.sidebar.toggle",
      category: "Session",
      run: () => {
        batch(() => {
          const isVisible = sidebarVisible()
          setSidebar(() => (isVisible ? "hide" : "auto"))
          setSidebarOpen(!isVisible)
        })
        dialog.clear()
      },
    },
    {
      title: conceal() ? "Disable code concealment" : "Enable code concealment",
      value: "session.toggle.conceal",
      category: "Session",
      run: () => {
        setConceal((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: showTimestamps() ? "Hide timestamps" : "Show timestamps",
      value: "session.toggle.timestamps",
      category: "Session",
      slash: {
        name: "timestamps",
        aliases: ["toggle-timestamps"],
      },
      run: () => {
        setTimestamps((prev) => (prev === "show" ? "hide" : "show"))
        dialog.clear()
      },
    },
    {
      title: (() => {
        const next = nextThinkingMode(thinkingMode())
        if (next === "hide") return "Collapse thinking"
        return "Expand thinking"
      })(),
      value: "session.toggle.thinking",
      category: "Session",
      slash: {
        name: "thinking",
        aliases: ["toggle-thinking"],
      },
      run: () => {
        thinking.set(nextThinkingMode(thinkingMode()))
        dialog.clear()
      },
    },
    {
      title: showDetails() ? "Hide tool details" : "Show tool details",
      value: "session.toggle.actions",
      category: "Session",
      run: () => {
        setShowDetails((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: "Toggle session scrollbar",
      value: "session.toggle.scrollbar",
      category: "Session",
      run: () => {
        setShowScrollbar((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: showGenericToolOutput() ? "Hide generic tool output" : "Show generic tool output",
      value: "session.toggle.generic_tool_output",
      category: "Session",
      run: () => {
        setShowGenericToolOutput((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: "Page up",
      value: "session.page.up",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(-scroll.height / 2)
        dialog.clear()
      },
    },
    {
      title: "Page down",
      value: "session.page.down",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(scroll.height / 2)
        dialog.clear()
      },
    },
    {
      title: "Line up",
      value: "session.line.up",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(-1)
        dialog.clear()
      },
    },
    {
      title: "Line down",
      value: "session.line.down",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(1)
        dialog.clear()
      },
    },
    {
      title: "Half page up",
      value: "session.half.page.up",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(-scroll.height / 4)
        dialog.clear()
      },
    },
    {
      title: "Half page down",
      value: "session.half.page.down",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(scroll.height / 4)
        dialog.clear()
      },
    },
    {
      title: "First message",
      value: "session.first",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollTo(0)
        dialog.clear()
      },
    },
    {
      title: "Last message",
      value: "session.last",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollTo(scroll.scrollHeight)
        dialog.clear()
      },
    },
    {
      title: "Jump to last user message",
      value: "session.messages_last_user",
      category: "Session",
      hidden: true,
      run: () => {
        const messages = sync.data.message[route.sessionID]
        if (!messages || !messages.length) return

        // Find the most recent user message with non-ignored, non-synthetic text parts
        for (let i = messages.length - 1; i >= 0; i--) {
          const message = messages[i]
          if (!message || message.role !== "user") continue

          const parts = sync.data.part[message.id]
          if (!parts || !Array.isArray(parts)) continue

          const hasValidTextPart = parts.some(
            (part) => part && part.type === "text" && !part.synthetic && !part.ignored,
          )

          if (hasValidTextPart) {
            const child = scroll.getChildren().find((child) => {
              return child.id === message.id
            })
            if (child) scroll.scrollBy(child.y - scroll.y - 1)
            break
          }
        }
      },
    },
    {
      title: "Next message",
      value: "session.message.next",
      category: "Session",
      hidden: true,
      run: () => scrollToMessage("next", dialog),
    },
    {
      title: "Previous message",
      value: "session.message.previous",
      category: "Session",
      hidden: true,
      run: () => scrollToMessage("prev", dialog),
    },
    {
      title: "Copy last assistant message",
      value: "messages.copy",
      category: "Session",
      slash: {
        name: "copy",
      },
      run: () => {
        const revertID = session()?.revert?.messageID
        const lastAssistantMessage = messages().findLast(
          (msg) => msg.role === "assistant" && (!revertID || msg.id < revertID),
        )
        if (!lastAssistantMessage) {
          toast.show({ message: t("session.noAssistantMessages"), variant: "error" })
          dialog.clear()
          return
        }

        const parts = sync.data.part[lastAssistantMessage.id] ?? []
        const textParts = parts.filter((part) => part.type === "text")
        if (textParts.length === 0) {
          toast.show({ message: t("session.noTextParts"), variant: "error" })
          dialog.clear()
          return
        }

        const text = textParts
          .map((part) => part.text)
          .join("\n")
          .trim()
        if (!text) {
          toast.show({
            message: t("session.noTextContent"),
            variant: "error",
          })
          dialog.clear()
          return
        }

        Clipboard.copy(text)
          .then(() => toast.show({ message: t("session.messageCopied"), variant: "success" }))
          .catch(() => toast.show({ message: t("session.copyFailed"), variant: "error" }))
        dialog.clear()
      },
    },
    {
      title: "Rate last assistant message helpful",
      value: "messages.feedback.up",
      category: "Session",
      run: () => submitFeedback("up", dialog, { toast, session, messages }),
    },
    {
      title: "Rate last assistant message not helpful",
      value: "messages.feedback.down",
      category: "Session",
      run: () => submitFeedback("down", dialog, { toast, session, messages }),
    },
    {
      title: "Copy session transcript",
      value: "session.copy",
      category: "Session",
      slash: {
        name: "copy-session",
      },
      run: async () => {
        try {
          const sessionData = session()
          if (!sessionData) return
          const allMessages = await sdk.client.session.messages({ sessionID: sessionData.id }, { throwOnError: true })
          const sessionMessages = allMessages.data.map((msg) => ({
            info: msg.info,
            parts: msg.parts,
          }))
          const transcript = formatTranscript(
            sessionData,
            sessionMessages,
            {
              thinking: showThinking(),
              toolDetails: showDetails(),
              assistantMetadata: showAssistantMetadata(),
              providers: sync.data.provider,
            },
          )
          await Clipboard.copy(transcript)
          toast.show({ message: t("session.transcriptCopied"), variant: "success" })
        } catch {
          toast.show({ message: t("session.transcriptCopyFailed"), variant: "error" })
        }
        dialog.clear()
      },
    },
    {
      title: "Export session transcript",
      value: "session.export",
      category: "Session",
      slash: {
        name: "export",
      },
      run: async () => {
        try {
          const sessionData = session()
          if (!sessionData) return

          const defaultFilename = `session-${sessionData.id.slice(0, 8)}.md`

          const options = await DialogExportOptions.show(
            dialog,
            defaultFilename,
            showThinking(),
            showDetails(),
            showAssistantMetadata(),
            false,
          )

          if (options === null) return

          const allMessages = await sdk.client.session.messages({ sessionID: sessionData.id }, { throwOnError: true })
          const sessionMessages = allMessages.data.map((msg) => ({
            info: msg.info,
            parts: msg.parts,
          }))

          const transcript = formatTranscript(
            sessionData,
            sessionMessages,
            {
              thinking: options.thinking,
              toolDetails: options.toolDetails,
              assistantMetadata: options.assistantMetadata,
              providers: sync.data.provider,
            },
          )

          if (options.openWithoutSaving) {
            // Just open in editor without saving
            await Editor.open({ value: transcript, renderer })
          } else {
            const exportDir = process.cwd()
            const filename = options.filename.trim()
            const filepath = path.join(exportDir, filename)

            await Filesystem.write(filepath, transcript)

            // Open with EDITOR if available
            const result = await Editor.open({ value: transcript, renderer })
            if (result !== undefined) {
              await Filesystem.write(filepath, result)
            }

            toast.show({ message: t("session.exported", { file: filename }), variant: "success" })
          }
        } catch {
          toast.show({ message: t("session.exportFailed"), variant: "error" })
        }
        dialog.clear()
      },
    },
    {
      title: "Go to child session",
      value: "session.child.first",
      category: "Session",
      hidden: true,
      run: () => {
        moveFirstChild()
        dialog.clear()
      },
    },
    {
      title: "Go to parent session",
      value: "session.parent",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID,
      run: childSessionHandler(() => {
        const parentID = session()?.parentID
        if (parentID) {
          navigate({
            type: "session",
            sessionID: parentID,
          })
        }
        dialog.clear()
      }),
    },
    {
      title: "Next child session",
      value: "session.child.next",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID,
      run: childSessionHandler(() => {
        moveChild(1)
        dialog.clear()
      }),
    },
    {
      title: "Previous child session",
      value: "session.child.previous",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID,
      run: childSessionHandler(() => {
        moveChild(-1)
        dialog.clear()
      }),
    },
  ])

  const sessionCommands = createMemo(() =>
    sessionCommandList().map((command) => ({
      namespace: "palette",
      name: command.value,
      desc: "description" in command ? command.description : undefined,
      slashName: "slash" in command ? command.slash?.name : undefined,
      slashAliases: "slash" in command ? command.slash?.aliases : undefined,
      ...command,
    })),
  )

  useBindings(() => ({
    commands: sessionCommands(),
  }))

  useBindings(() => ({
    enabled: command.matcher,
    bindings: tuiConfig.keybinds.gather("session", sessionBindingCommands),
  }))

  const revertInfo = createMemo(() => session()?.revert)
  const revertMessageID = createMemo(() => revertInfo()?.messageID)

  const revertDiffFiles = createMemo(() => getRevertDiffFiles(revertInfo()?.diff ?? ""))

  const revertRevertedMessages = createMemo(() => {
    const messageID = revertMessageID()
    if (!messageID) return []
    return messages().filter((x) => x.id >= messageID && x.role === "user")
  })

  const revert = createMemo(() => {
    const info = revertInfo()
    if (!info) return
    if (!info.messageID) return
    return {
      messageID: info.messageID,
      reverted: revertRevertedMessages(),
      diff: info.diff,
      diffFiles: revertDiffFiles(),
    }
  })

  // snap to bottom when session changes
  createEffect(on(() => route.sessionID, toBottom))

  return (
    <PathFormatterProvider path={session()?.directory}>
      <context.Provider
        value={{
          get width() {
            return contentWidth()
          },
          sessionID: route.sessionID,
          conceal,
          thinkingMode,
          showThinking,
          showTimestamps,
          showDetails,
          showGenericToolOutput,
          diffWrapMode,
          providers,
          sync,
          tui: tuiConfig,
        }}
      >
        {/* The transcript takes the growing left cell; the divider and the
            sidebar follow it, so the sidebar stays on the RIGHT in every
            screen (it must never jump sides when a chat is opened). */}
        <box
          ref={(node: any) => (resizeRow = node)}
          flexDirection="row"
          flexGrow={1}
          minHeight={0}
          onMouseDrag={(event: any) => {
            event?.preventDefault?.()
            resize.dragTo(event.x)
          }}
          // Terminals that report held-pointer movement as `move` still resize.
          onMouseMove={(event: any) => {
            event?.preventDefault?.()
            resize.dragTo(event.x)
          }}
          onMouseUp={() => resize.end()}
          onMouseDragEnd={() => resize.end()}
          // `out` also fires when the pointer crosses between children, so end
          // the drag only when the pointer actually left the session row.
          onMouseOut={(event: any) => {
            if (!resizeRow) return
            const inside =
              event.x >= resizeRow.x &&
              event.x < resizeRow.x + resizeRow.width &&
              event.y >= resizeRow.y &&
              event.y < resizeRow.y + resizeRow.height
            if (!inside) resize.end()
          }}
        >
          <box flexGrow={1} minHeight={0} paddingLeft={2} paddingRight={2} gap={1}>
            <Show when={session()}>
              <scrollbox
                ref={(r) => (scroll = r)}
                viewportOptions={{
                  paddingRight: showScrollbar() ? 1 : 0,
                }}
                verticalScrollbarOptions={{
                  paddingLeft: 1,
                  visible: showScrollbar(),
                  trackOptions: {
                    backgroundColor: theme.backgroundElement,
                    foregroundColor: theme.border,
                  },
                }}
                stickyScroll={true}
                stickyStart="bottom"
                flexGrow={1}
                scrollAcceleration={scrollAcceleration()}
              >
                <box height={1} />
                <Show when={session()?.parentID && messages().length === 0}>
                  <box paddingLeft={3}>
                    <text fg={theme.textMuted}>{t("status.initializing")}</text>
                  </box>
                </Show>
                <For each={messages()}>
                  {(message, index) => (
                    <Switch>
                      <Match when={message.id === revert()?.messageID}>
                        {(function () {
                          const command = useCommandPalette()
                          const redoShortcut = useCommandShortcut("session.redo")
                          const [hover, setHover] = createSignal(false)
                          const dialog = useDialog()

                          const handleUnrevert = async () => {
                            const confirmed = await DialogConfirm.show(
                              dialog,
                              "Confirm Redo",
                              "Are you sure you want to restore the reverted messages?",
                            )
                            if (confirmed) {
                              command.run("session.redo")
                            }
                          }

                          return (
                            <box
                              onMouseOver={() => setHover(true)}
                              onMouseOut={() => setHover(false)}
                              onMouseUp={handleUnrevert}
                              marginTop={1}
                              flexShrink={0}
                              border={["left"]}
                              customBorderChars={SplitBorder.customBorderChars}
                              borderColor={theme.backgroundPanel}
                            >
                              <box
                                paddingTop={1}
                                paddingBottom={1}
                                paddingLeft={2}
                                backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
                              >
                                <text fg={theme.textMuted}>
                                  {t("status.messagesReverted", { count: revert()!.reverted.length })}
                                </text>
                                <text fg={theme.textMuted}>
                                  {t("status.redoHint", { shortcut: redoShortcut() })}
                                </text>
                                <Show when={revert()!.diffFiles?.length}>
                                  <box marginTop={1}>
                                    <For each={revert()!.diffFiles}>
                                      {(file) => (
                                        <text fg={theme.text}>
                                          {file.filename}
                                          <Show when={file.additions > 0}>
                                            <span style={{ fg: theme.diffAdded }}> +{file.additions}</span>
                                          </Show>
                                          <Show when={file.deletions > 0}>
                                            <span style={{ fg: theme.diffRemoved }}> -{file.deletions}</span>
                                          </Show>
                                        </text>
                                      )}
                                    </For>
                                  </box>
                                </Show>
                              </box>
                            </box>
                          )
                        })()}
                      </Match>
                      <Match when={revert()?.messageID && message.id >= revert()!.messageID}>
                        <></>
                      </Match>
                      <Match when={message.role === "user"}>
                        <Show
                          when={!sync.data.trimmed[message.id]}
                          fallback={<TrimmedHistoryRow message={message} onLoad={() => void sync.parts.ensure(message.id)} />}
                        >
                        <UserMessage
                          index={index()}
                          onMouseUp={() => {
                            const msgs = messages()
                            const idx = msgs.indexOf(message)
                            const ids: string[] = []
                            for (let i = idx + 1; i < msgs.length && msgs[i].role === "assistant"; i++) {
                              ids.push(msgs[i].id)
                            }
                            if (ids.length === 0) return
                            // Toggle: if any completed message in the group is visible, collapse all completed ones
                            const anyVisible = ids.some((id) => !collapsed[id])
                            if (anyVisible) {
                              // Collapse only completed messages (never collapse pending)
                              for (const id of ids) {
                                const m = msgs.find((x) => x.id === id)
                                if (m && 'completed' in m.time && m.time.completed) setCollapsed(id, true)
                              }
                            } else {
                              // All collapsed — expand everything
                              for (const id of ids) setCollapsed(id, false)
                            }
                          }}
                          onAction={() => {
                            if (renderer.getSelection()?.getSelectedText()) return
                            dialog.replace(() => (
                              <DialogMessage
                                messageID={message.id}
                                sessionID={route.sessionID}
                                setPrompt={(promptInfo) => prompt?.set(promptInfo)}
                              />
                            ))
                          }}
                          collapsedNext={(() => {
                            const msgs = messages()
                            const idx = msgs.indexOf(message)
                            let hasAssistant = false
                            let anyVisible = false
                            for (let i = idx + 1; i < msgs.length && msgs[i].role === "assistant"; i++) {
                              hasAssistant = true
                              if (!collapsed[msgs[i].id]) anyVisible = true
                            }
                            if (!hasAssistant) return undefined
                            return anyVisible ? false : true // false=expanded, true=collapsed
                          })()}
                          message={message as UserMessage}
                          parts={sync.data.part[message.id] ?? []}
                          pending={pending()}
                          onForceSend={() => {
                            const status = sync.data.session_status?.[route.sessionID]
                            if (status?.type !== "idle") void sdk.client.session.abort({ sessionID: route.sessionID })
                            const parts = sync.data.part[message.id]
                            if (parts && route.sessionID) {
                              const text = parts
                                .filter((p: Part) => p.type === "text" && !("synthetic" in p && (p as any).synthetic))
                                .map((p: any) => p.text)
                                .join("\n\n")
                              if (text.trim()) {
                                const agent = local.agent.current()
                                const model = local.model.current()
                                void sdk.client.session.prompt({
                                  sessionID: route.sessionID,
                                  ...model,
                                  messageID: MessageID.ascending(),
                                  agent: agent?.name ?? "",
                                  model,
                                  variant: local.model.variant.current(),
                                  parts: [{ id: PartID.ascending(), type: "text" as const, text: text.trim() }],
                                }).catch(() => {})
                              }
                            }
                          }}
                        />
                        </Show>
                      </Match>
                      <Match when={message.role === "assistant"}>
                        <Show
                          when={!sync.data.trimmed[message.id]}
                          fallback={<TrimmedHistoryRow message={message} onLoad={() => void sync.parts.ensure(message.id)} />}
                        >
                        <Show when={!collapsed[message.id] || !('completed' in message.time && message.time.completed)}>{/* nocowboy_change - collapse, never collapse pending */}
                        <AssistantMessage
                          last={lastAssistant()?.id === message.id}
                          message={message as AssistantMessage}
                          parts={sync.data.part[message.id] ?? []}
                        />
                        </Show>
                        </Show></Match>
                    </Switch>
                  )}
                </For>
              </scrollbox>
              <box flexShrink={0} width="100%" minWidth={0}>
                <Show when={permissions().length > 0}>
                  <PermissionPrompt request={permissions()[0]} />
                </Show>
                <Show when={permissions().length === 0 && question()} keyed>
                  {(request) => (
                    <QuestionPrompt
                      request={request}
                      nonBlocking={request.blocking === false}
                      inputFocused={() => prompt?.focused ?? false}
                    />
                  )}
                </Show>
                <Show when={permissions().length === 0 && !question()}>
                  <Show when={blockingSuggestion()} keyed>
                    {(request) => <SuggestPrompt request={request} />}
                  </Show>
                </Show>
                <Show when={session()?.parentID}>
                  <SubagentFooter />
                </Show>
                <Show when={networkVisible()}>
                  <NetworkPrompt request={network()[0]} />
                </Show>
                <Show when={!session()?.parentID}>
                  <TuiPluginRuntime.Slot
                    name="session_prompt"
                    mode="replace"
                    session_id={route.sessionID}
                    visible={visible()}
                    disabled={disabled()}
                    on_submit={toBottom}
                    ref={bind}
                  >
                    {/* nocowboy_change — styled input box */}
                    <Prompt
                        visible={visible()}
                        ref={bind}
                        disabled={disabled()}
                        onSubmit={() => {
                          toBottom()
                        }}
                        sessionID={route.sessionID}
                        right={
                          <box flexDirection="row">
                            {/* nocowboy_change — control order: mode badges, then icon toolbar, then submit/voice */}
                            <NocowboyToolbar sessionID={route.sessionID} />
                            <AttachButton />
                            <PasteButton />
                            <PromptResetButton onPress={() => prompt?.set({ input: "", parts: [] })} />
                            <PromptSubmitButton onPress={() => prompt?.submit()} />
                            <VoiceButton onResult={(text) => {
  const cur = prompt?.current?.input ?? ""
  prompt?.set({ input: cur + (cur ? "\n" : "") + text, parts: [] })
}} />
                            <TuiPluginRuntime.Slot name="session_prompt_right" session_id={route.sessionID} />
                          </box>
                        }
                      />
                    </TuiPluginRuntime.Slot>
                </Show>
                </box>
            </Show>
            <Toast />
          </box>
          <Show when={sidebarVisible() && wide()}>
            <SidebarDivider />
          </Show>
          <Show when={sidebarVisible()}>
            <Switch>
              <Match when={wide()}>
                <Sidebar sessionID={route.sessionID} />
              </Match>
              <Match when={!wide()}>
                <box
                  position="absolute"
                  top={0}
                  left={0}
                  right={0}
                  bottom={0}
                  alignItems="flex-end"
                  backgroundColor={RGBA.fromInts(0, 0, 0, 70)}
                >
                  <Sidebar sessionID={route.sessionID} />
                </box>
              </Match>
            </Switch>
          </Show>
        </box>
      </context.Provider>
    </PathFormatterProvider>
  )
}

const MIME_BADGE: Record<string, string> = {
  "text/plain": "txt",
  "image/png": "img",
  "image/jpeg": "img",
  "image/gif": "img",
  "image/webp": "img",
  "application/pdf": "pdf",
  "application/x-directory": "dir",
}

/**
 * A message whose bodies were dropped by the client retention window
 * (`part-window`). The row is deliberately not blank: it says the history lives
 * on the server and offers to load it, so the bounded store is never
 * indistinguishable from lost data.
 *
 * Loading is explicit (click, keyboard jump, or the message dialog) rather than
 * automatic on render: the scrollbox builds every row, so auto-loading would
 * refill the store and undo the bound.
 */
function TrimmedHistoryRow(props: { message: Message; onLoad: () => void }) {
  const { theme } = useTheme()
  return (
    <box paddingLeft={3} paddingRight={3} onMouseDown={() => props.onLoad()}>
      <text fg={theme.textMuted}>
        {t("session.historyTrimmed")}
        {" · "}
        <span style={{ fg: theme.primary }}>{t("session.historyLoad")}</span>
      </text>
    </box>
  )
}

function UserMessage(props: {
  message: UserMessage
  parts: Part[]
  onMouseUp: () => void
  index: number
  pending?: string
  onAction?: () => void
  collapsedNext?: boolean
  onForceSend?: () => void
}) {
  const ctx = use()
  const local = useLocal()
  const text = createMemo(() => {
    const texts = props.parts
      .map((x) => {
        if (x.type === "text" && !x.synthetic) {
          return x.text
        }
        return null
      })
      .filter(Boolean)
    return texts.join("\n\n")
  })
  const files = createMemo(() => props.parts.flatMap((x) => (x.type === "file" ? [x] : [])))
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const queued = createMemo(() => props.pending && props.message.id > props.pending)
  const color = createMemo(() => {
    const agent = local.agent.color(props.message.agent)
    if (props.collapsedNext === true) return theme.backgroundPanel
    if (props.collapsedNext === false) return RGBA.fromInts(0xff, 0x68, 0x00)
    return agent
  })
  const queuedFg = createMemo(() => selectedForeground(theme, color()))
  const metadataVisible = createMemo(() => queued() || ctx.showTimestamps())

  const compaction = createMemo(() => props.parts.find((x) => x.type === "compaction"))

  return (
    <>
      <Show when={text()}>
        <box
          id={props.message.id}
          border={["left"]}
          borderColor={color()}
          customBorderChars={SplitBorder.customBorderChars}
          marginTop={props.index === 0 ? 0 : 1}
        >
          <box
            onMouseOver={() => {
              setHover(true)
            }}
            onMouseOut={() => {
              setHover(false)
            }}
            flexDirection="row"
            onMouseUp={props.onMouseUp}
            paddingTop={1}
            paddingBottom={1}
            paddingLeft={2}
            backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
            flexShrink={0}
          ><text
              onMouseUp={() => props.onAction?.()}
              paddingRight={1}
              fg={theme.textMuted}
            >
              ⋮
            </text><text fg={theme.text}>{text()}</text>
            <Show when={files().length}>
              <box flexDirection="row" paddingBottom={metadataVisible() ? 1 : 0} paddingTop={1} gap={1} flexWrap="wrap">
                <For each={files()}>
                  {(file) => {
                    const bg = createMemo(() => {
                      if (file.mime.startsWith("image/")) return theme.accent
                      if (file.mime === "application/pdf") return theme.primary
                      return theme.secondary
                    })
                    return (
                      <text fg={theme.text}>
                        <span style={{ bg: bg(), fg: theme.background }}> {MIME_BADGE[file.mime] ?? file.mime} </span>
                        <span style={{ bg: theme.backgroundElement, fg: theme.textMuted }}> {file.filename} </span>
                      </text>
                    )
                  }}
                </For>
              </box>
            </Show>
            <Show
              when={queued()}
              fallback={
                <Show when={ctx.showTimestamps()}>
                  <text fg={theme.textMuted}>
                    <span style={{ fg: theme.textMuted }}>
                      {Locale.todayTimeOrDateTime(props.message.time.created)}
                    </span>
                  </text>
                </Show>
              }
             >
               <text fg={theme.textMuted} onMouseUp={props.onForceSend}>
                 <span style={{ bg: color(), fg: queuedFg(), bold: true }}> {t("status.queued")} </span>
                 <span style={{ fg: theme.textMuted }}> {t("status.force")}</span>
               </text>
             </Show>
          </box>
        </box>
      </Show>
      <Show when={compaction()}>
        <box
          marginTop={1}
          border={["top"]}
          title=" Compaction "
          titleAlignment="center"
          borderColor={theme.borderActive}
        />
      </Show>
    </>
  )
}

function AssistantMessage(props: { message: AssistantMessage; parts: Part[]; last: boolean }) {
  const ctx = use()
  const local = useLocal()
  const { theme } = useTheme()
  const sync = useSync()
  const messages = createMemo(() => sync.data.message[props.message.sessionID] ?? [])
  const model = createMemo(() => Model.name(ctx.providers(), props.message.providerID, props.message.modelID))

  const final = createMemo(() => {
    return props.message.finish && !["tool-calls", "unknown"].includes(props.message.finish)
  })

  const duration = createMemo(() => {
    if (!final()) return 0
    if (!('completed' in props.message.time && props.message.time.completed)) return 0
    const user = messages().find((x) => x.role === "user" && x.id === props.message.parentID)
    if (!user || !user.time) return 0
    return props.message.time.completed - user.time.created
  })

  const childShortcut = useCommandShortcut("session.child.first")

  return (
    <>
      <For each={props.parts}>
        {(part, index) => {
          const component = createMemo(() => PART_MAPPING[part.type as keyof typeof PART_MAPPING])
          return (
            <Show when={component()}>
              <Dynamic
                last={index() === props.parts.length - 1}
                component={component()}
                part={part as any}
                message={props.message}
              />
            </Show>
          )
        }}
      </For>
      <Show when={props.parts.some((x) => x.type === "tool" && x.tool === "task")}>
        <box paddingTop={1} paddingLeft={3}>
          <text fg={theme.text}>
            {childShortcut()}
            <span style={{ fg: theme.textMuted }}> {t("status.viewSubagents")}</span>
          </text>
        </box>
      </Show>
      <Show when={props.message.error && props.message.error.name !== "MessageAbortedError"}>
        {/* nocowboy_change start - Kilo-specific error display */}
        <ErrorBlock
          error={props.message.error!}
          fallback={
            <box
              border={["left"]}
              paddingTop={1}
              paddingBottom={1}
              paddingLeft={2}
              marginTop={1}
              backgroundColor={theme.backgroundPanel}
              customBorderChars={SplitBorder.customBorderChars}
              borderColor={theme.error}
            >
              <text fg={theme.textMuted}>{String(props.message.error?.data?.message ?? "")}</text>
            </box>
          }
        />
        </Show>
      <Switch>
        <Match when={props.last || final() || props.message.error?.name === "MessageAbortedError"}>
          <box paddingLeft={3}>
            <text marginTop={1}>
              <span
                style={{
                  fg:
                    props.message.error?.name === "MessageAbortedError"
                      ? theme.textMuted
                      : local.agent.color(props.message.agent),
                }}
              >
                ▣{" "}
              </span>{" "}
              <span style={{ fg: theme.text }}>{Locale.titlecase(props.message.mode)}</span>
              <span style={{ fg: theme.textMuted }}> · {model()}</span>
              <Show when={duration()}>
                <span style={{ fg: theme.textMuted }}> · {Locale.duration(duration())}</span>
              </Show>
              <Show when={props.message.error?.name === "MessageAbortedError"}>
                <span style={{ fg: theme.textMuted }}>{t("status.interrupted")}</span>
              </Show>
            </text>
          </box>
        </Match>
      </Switch>
    </>
  )
}

const PART_MAPPING = {
  text: TextPart,
  tool: ToolPart,
  reasoning: ReasoningPart,
}

function ReasoningPart(props: { last: boolean; part: ReasoningPart; message: AssistantMessage }) {
  const { theme, subtleSyntax } = useTheme()
  const ctx = use()
  // Collapsed by default in hide mode: a single line throughout, so the
  // layout never shifts. Click to open the full markdown block, click to close.
  const [expanded, setExpanded] = createSignal(false)

  const content = createMemo(() => {
    // OpenRouter encrypts some reasoning blocks; drop the placeholder.
    return props.part.text.replace("[REDACTED]", "").trim()
  })
  // Reasoning is finalized when the server sets `time.end` (see processor.ts).
  // Flips independently of the parent message completing.
  const isDone = createMemo(() => props.part.time.end !== undefined)
  const inMinimal = createMemo(() => ctx.thinkingMode() === "hide")
  const duration = createMemo(() => {
    const end = props.part.time.end
    return end === undefined ? 0 : Math.max(0, end - props.part.time.start)
  })
  // OpenAI / Copilot / opencode-via-OpenAI emit `**Title**\n\n<body>` summary
  // blocks. Surface the title both while streaming and after settling so the
  // collapsed line carries real signal, not just a duration.
  const title = createMemo(() => reasoningTitle(content()))

  const toggle = () => {
    if (!inMinimal()) return
    setExpanded((prev) => !prev)
  }

  return (
    <Show when={content()}>
      <Switch>
        <Match when={!inMinimal() || expanded()}>
          {/* Full markdown block: `show` mode, or `hide` after the user opens it. */}
          <box
            id={"text-" + props.part.id}
            paddingLeft={2}
            marginTop={1}
            flexDirection="column"
            border={["left"]}
            customBorderChars={SplitBorder.customBorderChars}
            borderColor={theme.backgroundElement}
            onMouseUp={toggle}
          >
            <code
              filetype="markdown"
              drawUnstyledText={false}
              streaming={true}
              syntaxStyle={subtleSyntax()}
              content={(inMinimal() ? icons.foldOpen + " " : "") + (isDone() ? "_Thought:_ " : "_Thinking:_ ") + content()}
              conceal={ctx.conceal()}
              fg={theme.textMuted}
            />
          </box>
        </Match>
        <Match when={isDone()}>
          {/* Settled: ▶ at the start as the click-to-expand cue. */}
          <box id={"text-" + props.part.id} paddingLeft={3} marginTop={1} flexShrink={0} onMouseUp={toggle}>
            <text fg={theme.textMuted} wrapMode="none">
              {icons.foldClosed + " " +
                (title()
                  ? t("session.thoughtPrefix") + title() + " · " + Locale.duration(duration())
                  : t("session.thoughtFor") + Locale.duration(duration()))}
            </text>
          </box>
        </Match>
        <Match when={true}>
          {/* Streaming: leading animated spinner, no disclosure arrow yet — it
              snaps in once reasoning settles, signalling "done, click to expand". */}
          <box id={"text-" + props.part.id} paddingLeft={3} marginTop={1} flexShrink={0} onMouseUp={toggle}>
            <Spinner color={theme.textMuted}>{title() ? t("session.thinkingPrefix") + title() : t("session.thinkingLabel")}</Spinner>
          </box>
        </Match>
      </Switch>
    </Show>
  )
}

function TextPart(props: { last: boolean; part: TextPart; message: AssistantMessage }) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const content = createMemo(() => {
    const raw = props.part.text.trim()
    // 1. Normalise table column widths for cleaner alignment
    const withTables = formatMarkdownTables(raw)
    // 2. Add OSC 8 hyperlink sequences so URLs are clickable in supported terminals
    return linkifyMarkdown(withTables)
  })
  return (
    <Show when={props.part.text.trim()}>
      <box id={"text-" + props.part.id} paddingLeft={3} marginTop={1} flexShrink={0}>
        <markdown
          syntaxStyle={syntax()}
          streaming={true}
          internalBlockMode="top-level"
          content={content()}
          tableOptions={{ style: "grid" }}
          conceal={ctx.conceal()}
          fg={theme.markdownText}
          bg={theme.background}
        />
      </box>
    </Show>
  )
}

// Pending messages moved to individual tool pending functions

function ToolPart(props: { last: boolean; part: ToolPart; message: AssistantMessage }) {
  const ctx = use()
  const sync = useSync()

  // Hide tool if showDetails is false and tool completed successfully
  const shouldHide = createMemo(() => {
    if (ctx.showDetails()) return false
    // Long operations are the exception: their result is the answer the user
    // asked for (merge SHA, commit SHA, failure reason). Hiding them turned a
    // 60-second stream into "it vanished".
    if (props.part.tool === "worktree" || props.part.tool === "commit") return false
    if (props.part.state.status !== "completed") return false
    return true
  })

  const toolprops = {
    get metadata() {
      return props.part.state.status === "pending" ? {} : (props.part.state.metadata ?? {})
    },
    get input() {
      return props.part.state.input ?? {}
    },
    get output() {
      return props.part.state.status === "completed" ? props.part.state.output : undefined
    },
    get permission() {
      const permissions = sync.data.permission[props.message.sessionID] ?? []
      const permissionIndex = permissions.findIndex((x) => x.tool?.callID === props.part.callID)
      return permissions[permissionIndex]
    },
    get tool() {
      return props.part.tool
    },
    get part() {
      return props.part
    },
  }

  return (
    <Show when={!shouldHide()}>
      <Switch>
        <Match when={props.part.tool === ShellID.ToolID}>
          <Shell {...toolprops} />
        </Match>
        <Match when={props.part.tool === "glob"}>
          <Glob {...toolprops} />
        </Match>
        <Match when={props.part.tool === "read"}>
          <Read {...toolprops} />
        </Match>
        <Match when={props.part.tool === "grep"}>
          <Grep {...toolprops} />
        </Match>
        <Match when={props.part.tool === "background_process"}>
          <BackgroundProcess {...toolprops} />
        </Match>
        <Match when={props.part.tool === "semantic_search"}>
          <SemanticSearch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "webfetch"}>
          <WebFetch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "websearch"}>
          <WebSearch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "write"}>
          <Write {...toolprops} />
        </Match>
        <Match when={props.part.tool === "edit"}>
          <Edit {...toolprops} />
        </Match>
        <Match when={props.part.tool === "task"}>
          <Task {...toolprops} />
        </Match>
        <Match when={props.part.tool === "apply_patch"}>
          <ApplyPatch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "todowrite"}>
          <TodoWrite {...toolprops} />
        </Match>
        <Match when={props.part.tool === "question"}>
          <Question {...toolprops} />
        </Match>
        <Match when={props.part.tool === "suggest"}>
          {/* The decision renders through the shared question picker in the footer. */}
          <Suggest {...toolprops} InlineTool={InlineTool} BlockTool={BlockTool} />
        </Match>
        <Match when={props.part.tool === "skill"}>
          <Skill {...toolprops} />
        </Match>
        <Match when={props.part.tool === "worktree"}>
          <Worktree {...toolprops} />
        </Match>
        <Match when={props.part.tool === "commit"}>
          <Commit {...toolprops} />
        </Match>
        <Match when={true}>
          <GenericTool {...toolprops} />
        </Match>
      </Switch>
    </Show>
  )
}

type ToolProps<T> = {
  input: Partial<Tool.InferParameters<T>>
  metadata: Partial<Tool.InferMetadata<T>>
  permission: Record<string, any>
  tool: string
  output?: string
  part: ToolPart
}

/**
 * Worktree merge has no shell to fall back on: git can take minutes (hooks,
 * verification, rebase) and the user must always see what is happening, how
 * long it has been running, and how to cancel. The server streams every step
 * into `metadata.progress`; this renderer keeps the last lines visible and
 * shows a stall/timeout/cancel banner instead of a frozen row.
 */
function Worktree(props: ToolProps<any>) {
  const { theme } = useTheme()
  const running = createMemo(() => props.part.state.status === "running")
  const progress = useWorktreeProgress({
    input: () => (props.input ?? {}) as Record<string, unknown>,
    metadata: () => (props.metadata ?? {}) as Record<string, unknown>,
    running,
  })

  return (
    <BlockTool
      title={progress.title()}
      part={props.part}
      spinner={running()}
      onClick={progress.overflow() ? progress.toggle : undefined}
    >
      <box gap={1}>
        <text fg={theme.textMuted}>
          {progress.status()}
          {progress.elapsed() ? ` · ${progress.elapsed()}` : ""}
        </text>
        <Show when={progress.visible()}>
          <text fg={theme.text}>{progress.visible()}</text>
        </Show>
        <Show when={progress.overflow()}>
          <text fg={theme.textMuted}>{progress.expanded() ? t("tool.collapse") : t("tool.moreLines", { count: progress.lines().length })}</text>
        </Show>
        <Show when={progress.conflicts().length > 0}>
          <text fg={theme.error}>
            {t("tool.worktree.conflict")}: {progress.conflicts().join(", ")}
          </text>
        </Show>
        <Show when={running()}>
          <text fg={theme.textMuted}>{t("tool.worktree.hint.cancel")}</text>
        </Show>
        <Show when={!running() && progress.meta().ok === false}>
          <text fg={theme.textMuted}>{t("tool.worktree.hint.retry")}</text>
        </Show>
        <Show when={progress.verbosity() !== "min" && progress.meta().logPath}>
          <text fg={theme.textMuted}>{t("tool.worktree.hint.log", { path: progress.meta().logPath! })}</text>
        </Show>
      </box>
    </BlockTool>
  )
}

function Commit(props: ToolProps<any>) {
  const { theme } = useTheme()
  const running = createMemo(() => props.part.state.status === "running")
  const op = useOperationProgress({
    metadata: () => (props.metadata ?? {}) as Record<string, unknown>,
    running,
  })
  const failed = createMemo(() => op.meta().ok === false)
  const status = createMemo(() => {
    if (running()) return t("tool.commit.running")
    return failed() ? t("tool.commit.failed") : t("tool.commit.done")
  })

  return (
    <BlockTool
      title={t("tool.commit.title")}
      part={props.part}
      spinner={running()}
      onClick={op.overflow() ? op.toggle : undefined}
    >
      <box gap={1}>
        <text fg={failed() && !running() ? theme.error : theme.textMuted}>
          {status()}
          {op.elapsed() ? ` · ${op.elapsed()}` : ""}
        </text>
        <Show when={op.visible()}>
          <text fg={theme.text}>{op.visible()}</text>
        </Show>
        <Show when={op.overflow()}>
          <text fg={theme.textMuted}>{op.expanded() ? "collapse" : `${op.lines().length} lines`}</text>
        </Show>
      </box>
    </BlockTool>
  )
}

function GenericTool(props: ToolProps<any>) {
  const { theme } = useTheme()
  const ctx = use()
  // Live metadata wins over the final output: an unknown tool that streams
  // progress must not render as a silent gear row while it runs.
  const output = createMemo(() => {
    const live = (props.metadata as Record<string, unknown> | undefined)?.progress
    const current = (props.metadata as Record<string, unknown> | undefined)?.output
    const value = typeof live === "string" ? live : typeof current === "string" ? current : props.output
    return stripAnsi(value?.trim() ?? "")
  })
  const [expanded, setExpanded] = createSignal(false)
  const lines = createMemo(() => output().split("\n"))
  const maxLines = 1
  const overflow = createMemo(() => lines().length > maxLines)
  const limited = createMemo(() => {
    if (expanded() || !overflow()) return output()
    return [...lines().slice(0, maxLines), "…"].join("\n")
  })

  return (
    <Show
      when={output() && ctx.showGenericToolOutput()}
      fallback={
        <InlineTool icon={icons.settings} pending="Writing command..." complete={true} part={props.part}>
          {props.tool} {input(props.input)}
        </InlineTool>
      }
    >
      <BlockTool
        title={`# ${props.tool} ${input(props.input)}`}
        part={props.part}
        spinner={props.part.state.status === "running"}
        onClick={overflow() ? () => setExpanded((prev) => !prev) : undefined}
      >
        <box gap={1}>
          <text fg={theme.text}>{limited()}</text>
          <Show when={overflow()}>
            <text fg={theme.textMuted}>{expanded() ? icons.foldOpen + " " + t("tool.collapse") : t("tool.moreLines", { count: lines().length - 1 })}</text>
          </Show>
        </box>
      </BlockTool>
    </Show>
  )
}

function InlineTool(props: {
  icon: string
  iconColor?: RGBA
  complete: any
  pending: string
  spinner?: boolean
  children: JSX.Element
  part: ToolPart
  onClick?: () => void
}) {
  const [margin, setMargin] = createSignal(0)
  const { theme } = useTheme()
  const ctx = use()
  const sync = useSync()
  const renderer = useRenderer()
  const [hover, setHover] = createSignal(false)

  const permission = createMemo(() => {
    const callID = sync.data.permission[ctx.sessionID]?.at(0)?.tool?.callID
    if (!callID) return false
    return callID === props.part.callID
  })

  const fg = createMemo(() => {
    if (permission()) return theme.primary
    if (hover() && props.onClick) return theme.text
    if (props.complete) return theme.textMuted
    return theme.text
  })

  const error = createMemo(() => (props.part.state.status === "error" ? props.part.state.error : undefined))

  const denied = createMemo(
    () =>
      error()?.includes("QuestionRejectedError") ||
      error()?.includes("rejected permission") ||
      error()?.includes("specified a rule") ||
      error()?.includes("user dismissed"),
  )

  return (
    <box
      marginTop={margin()}
      paddingLeft={3}
      onMouseOver={() => props.onClick && setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={() => {
        if (renderer.getSelection()?.getSelectedText()) return
        props.onClick?.()
      }}
      renderBefore={function () {
        const el = this as BoxRenderable
        const parent = el.parent
        if (!parent) {
          return
        }
        if (el.height > 1) {
          setMargin(1)
          return
        }
        const children = parent.getChildren()
        const index = children.indexOf(el)
        const previous = children[index - 1]
        if (!previous) {
          setMargin(0)
          return
        }
        if (previous.height > 1 || previous.id.startsWith("text-")) {
          setMargin(1)
          return
        }
      }}
    >
      <Switch>
        <Match when={props.spinner}>
          <Spinner color={fg()} children={props.children} />
        </Match>
        <Match when={true}>
          <text paddingLeft={3} fg={fg()} attributes={denied() ? TextAttributes.STRIKETHROUGH : undefined}>
            <Show fallback={<>~ {props.pending}</>} when={props.complete}>
              <span style={{ fg: props.iconColor }}>{props.icon}</span> {props.children}
            </Show>
          </text>
        </Match>
      </Switch>
      <Show when={error() && !denied()}>
        <text fg={theme.error}>{error()}</text>
      </Show>
    </box>
  )
}

function BlockTool(props: {
  title: string
  children: JSX.Element
  onClick?: () => void
  part?: ToolPart
  spinner?: boolean
}) {
  const { theme } = useTheme()
  const renderer = useRenderer()
  const [hover, setHover] = createSignal(false)
  const error = createMemo(() => (props.part?.state.status === "error" ? props.part.state.error : undefined))
  return (
    <box
      border={["left"]}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      marginTop={1}
      gap={1}
      backgroundColor={hover() ? theme.backgroundMenu : theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.background}
      onMouseOver={() => props.onClick && setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={() => {
        if (renderer.getSelection()?.getSelectedText()) return
        props.onClick?.()
      }}
    >
      <Show
        when={props.spinner}
        fallback={
          <text paddingLeft={3} fg={theme.textMuted}>
            {props.title}
          </text>
        }
      >
        <Spinner color={theme.textMuted}>{props.title.replace(/^# /, "")}</Spinner>
      </Show>
      {props.children}
      <Show when={error()}>
        <text fg={theme.error}>{error()}</text>
      </Show>
    </box>
  )
}

function Shell(props: ToolProps<typeof ShellTool>) {
  const { theme } = useTheme()
  const pathFormatter = usePathFormatter()
  const isRunning = createMemo(() => props.part.state.status === "running")
  const output = createMemo(() => stripAnsi(props.metadata.output?.trim() ?? ""))
  const [expanded, setExpanded] = createSignal(false)
  const lines = createMemo(() => output().split("\n"))
  const overflow = createMemo(() => lines().length > 1)
  const limited = createMemo(() => {
    if (expanded() || !overflow()) return output()
    return [...lines().slice(0, 1), "…"].join("\n")
  })

  const workdirDisplay = createMemo(() => {
    const workdir = props.input.workdir
    if (!workdir || workdir === ".") return undefined
    return pathFormatter.format(workdir)
  })

  const title = createMemo(() => {
    const desc = props.input.description ?? t("session.shellLabel")
    const wd = workdirDisplay()
    if (!wd) return `# ${desc}`
    if (desc.includes(wd)) return `# ${desc}`
    return `# ${t("session.shellTitleWithDir", { desc, dir: wd })}`
  })

  return (
    <Switch>
      <Match when={props.metadata.output !== undefined}>
        <BlockTool
          title={title()}
          part={props.part}
          spinner={isRunning()}
          onClick={overflow() ? () => setExpanded((prev) => !prev) : undefined}
        >
          <box gap={1}>
            <text fg={theme.text}>$ {props.input.command}</text>
            <Show when={output()}>
              <text fg={theme.text}>{limited()}</text>
            </Show>
            <Show when={overflow()}>
              <text fg={theme.textMuted}>{expanded() ? icons.foldOpen + " " + t("tool.collapse") : t("tool.moreLines", { count: lines().length - 1 })}</text>
            </Show>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="$" pending="Writing command..." complete={props.input.command} part={props.part}>
          {props.input.command}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Write(props: ToolProps<typeof WriteTool>) {
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()
  const code = createMemo(() => {
    if (!props.input.content) return ""
    return props.input.content
  })

  return (
    <Switch>
      <Match when={props.metadata.diagnostics !== undefined}>
        <BlockTool title={"# Wrote " + pathFormatter.format(props.input.filePath)} part={props.part}>
          <line_number fg={theme.textMuted} minWidth={3} paddingRight={1}>
            <code
              conceal={false}
              fg={theme.text}
              filetype={filetype(props.input.filePath!)}
              syntaxStyle={syntax()}
              content={code()}
            />
          </line_number>
          <Diagnostics diagnostics={props.metadata.diagnostics} filePath={props.input.filePath ?? ""} />
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon={icons.arrowLeft} pending="Preparing write..." complete={props.input.filePath} part={props.part}>
          Write {pathFormatter.format(props.input.filePath)}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Glob(props: ToolProps<typeof GlobTool>) {
  const pathFormatter = usePathFormatter()
  return (
    <InlineTool icon={icons.search} pending="Finding files..." complete={props.input.pattern} part={props.part}>
      Glob "{props.input.pattern}" <Show when={props.input.path}>in {pathFormatter.format(props.input.path)} </Show>
      <Show when={props.metadata.count}>
        ({props.metadata.count} {props.metadata.count === 1 ? "match" : "matches"})
      </Show>
    </InlineTool>
  )
}

function Read(props: ToolProps<typeof ReadTool>) {
  const { theme } = useTheme()
  const pathFormatter = usePathFormatter()
  const isRunning = createMemo(() => props.part.state.status === "running")
  const loaded = createMemo(() => {
    if (props.part.state.status !== "completed") return []
    if (props.part.state.time.compacted) return []
    const value = props.metadata.loaded
    if (!value || !Array.isArray(value)) return []
    return value.filter((p): p is string => typeof p === "string")
  })
  return (
    <>
      <InlineTool
        icon={icons.arrowRight}
        pending="Reading file..."
        complete={props.input.filePath}
        spinner={isRunning()}
        part={props.part}
      >
        Read {pathFormatter.format(props.input.filePath)} {input(props.input, ["filePath"])}
      </InlineTool>
      <For each={loaded()}>
        {(filepath) => (
          <box paddingLeft={3}>
            <text paddingLeft={3} fg={theme.textMuted}>
              ↳ Loaded {pathFormatter.format(filepath)}
            </text>
          </box>
        )}
      </For>
    </>
  )
}

function Grep(props: ToolProps<typeof GrepTool>) {
  const pathFormatter = usePathFormatter()
  return (
    <InlineTool icon={icons.search} pending="Searching content..." complete={props.input.pattern} part={props.part}>
      Grep "{props.input.pattern}" <Show when={props.input.path}>in {pathFormatter.format(props.input.path)} </Show>
      <Show when={props.metadata.matches}>
        ({props.metadata.matches} {props.metadata.matches === 1 ? "match" : "matches"})
      </Show>
    </InlineTool>
  )
}

function WebFetch(props: ToolProps<typeof WebFetchTool>) {
  return (
    <InlineTool icon="%" pending="Fetching from the web..." complete={props.input.url} part={props.part}>
      WebFetch {props.input.url}
    </InlineTool>
  )
}

function WebSearch(props: ToolProps<typeof WebSearchTool>) {
  const metadata = () => props.metadata as { numResults?: number; provider?: unknown }
  return (
    <InlineTool icon={icons.provider} pending="Searching web..." complete={props.input.query} part={props.part}>
      {webSearchProviderLabel(metadata().provider)} "{props.input.query}"{" "}
      <Show when={metadata().numResults}>({metadata().numResults} results)</Show>
    </InlineTool>
  )
}

function BackgroundProcess(props: ToolProps<typeof BackgroundProcessTool>) {
  const sync = useSync()
  const pathFormatter = usePathFormatter()
  const running = createMemo(() => props.part.state.status === "running")
  const cmd = createMemo(() => (typeof props.input.command === "string" ? props.input.command : ""))
  const action = createMemo(() => props.input.action ?? "start")
  const desc = createMemo(() => props.input.description || cmd() || props.input.id || t("session.backgroundProcess"))
  const dir = createMemo(() => {
    const raw = props.input.workdir
    if (!raw || raw === ".") return undefined
    const base = sync.path.directory
    if (!base) return pathFormatter.format(raw)
    const abs = path.resolve(base, raw)
    if (abs === base) return undefined
    return pathFormatter.format(abs)
  })
  const status = createMemo(() => {
    if (typeof props.metadata.status === "string") return props.metadata.status
    if (typeof props.metadata.count === "number") return t("session.bgRunning", { count: props.metadata.count })
    return undefined
  })
  const title = createMemo(() => {
    if (action() === "list") return t("session.bgList")
    if (action() === "logs") return t("session.bgLogs", { desc: desc() })
    if (action() === "status") return t("session.bgStatus", { desc: desc() })
    if (action() === "stop") return t("session.bgStop", { desc: desc() })
    if (action() === "restart") return t("session.bgRestart", { desc: desc() })
    return t("session.bgStart", { desc: desc() })
  })

  return (
    <InlineTool
      icon="$"
      pending="Preparing background process..."
      complete={desc()}
      spinner={running()}
      part={props.part}
    >
      {title()}
      <Show when={dir()}> in {dir()}</Show>
      <Show when={cmd()}> · $ {cmd()}</Show>
      <Show when={status()}> ({status()})</Show>
    </InlineTool>
  )
}

function SemanticSearch(props: ToolProps<typeof SemanticSearchTool>) {
  const pathFormatter = usePathFormatter()
  const meta = createMemo(() => props.metadata as { results?: { length: number }[] })
  const args = createMemo(() => props.input as { query?: string; path?: string })
  const count = createMemo(() => meta().results?.length ?? 0)

  return (
    <InlineTool icon={icons.search} pending="Searching codebase..." complete={args().query} part={props.part}>
      Codebase Search "{args().query}" <Show when={args().path}>in {pathFormatter.format(args().path)} </Show>
      <Show when={count() > 0}>
        ({count()} {count() === 1 ? "result" : "results"})
      </Show>
    </InlineTool>
  )
}

function Task(props: ToolProps<typeof TaskTool>) {
  const { navigate } = useRoute()
  const sync = useSync()

  onMount(() => {
    if (props.metadata.sessionId && !sync.data.message[props.metadata.sessionId]?.length)
      void sync.session.sync(props.metadata.sessionId)
  })

  const messages = createMemo(() => sync.data.message[props.metadata.sessionId ?? ""] ?? [])

  const tools = createMemo(() => {
    return messages().flatMap((msg) =>
      (sync.data.part[msg.id] ?? [])
        .filter((part): part is ToolPart => part.type === "tool")
        .map((part) => ({ tool: part.tool, state: part.state })),
    )
  })

  const current = createMemo(() =>
    tools().findLast((x) => (x.state.status === "running" || x.state.status === "completed") && x.state.title),
  )

  const isRunning = createMemo(() => props.part.state.status === "running")

  const duration = createMemo(() => {
    const first = messages().find((x) => x.role === "user")?.time.created
    const last = messages().findLast((x) => x.role === "assistant")
    const completed = last && 'completed' in last.time && last.time.completed
    if (!first || !completed) return 0
    return completed - first
  })

  const content = createMemo(() => {
    if (!props.input.description) return ""
    const description =
      props.metadata.background === true ? `${props.input.description} (background)` : props.input.description
    let content = [`${Locale.titlecase(props.input.subagent_type ?? "General")} Task — ${description}`]

    if (isRunning()) {
      if (tools().length === 0) {
        content.push(`↳ Starting...`)
      } else if (current()) {
        const state = current()!.state
        const title = state.status === "running" || state.status === "completed" ? state.title : undefined
        content.push(`↳ ${Locale.titlecase(current()!.tool)} ${title}`)
      } else {
        content.push(`↳ ${tools().length} toolcalls`)
      }
    }

    if (props.part.state.status === "completed") {
      content.push(
        props.metadata.background === true
          ? `└ ${tools().length} toolcalls`
          : `└ ${tools().length} toolcalls · ${Locale.duration(duration())}`,
      )
    }

    return content.join("\n")
  })

  return (
    <InlineTool
      icon="│"
      spinner={isRunning()}
      complete={props.input.description}
      pending="Delegating..."
      part={props.part}
      onClick={() => {
        if (props.metadata.sessionId) {
          navigate({ type: "session", sessionID: props.metadata.sessionId })
        }
      }}
    >
      {content()}
    </InlineTool>
  )
}

function Edit(props: ToolProps<typeof EditTool>) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    // Default to "auto" behavior
    return ctx.width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(props.input.filePath))

  const diffContent = createMemo(() => props.metadata.diff)
  const hunks = createMemo(() => splitDiffHunks(diffContent() ?? ""))

  return (
    <Switch>
      <Match when={props.metadata.diff !== undefined}>
        <BlockTool title={"← Edit " + pathFormatter.format(props.input.filePath)} part={props.part}>
          <box paddingLeft={1} flexDirection="column">
            <For each={hunks()}>
              {(hunk, i) => (
                <>
                  <Show when={i() > 0}>
                    <text fg={theme.textMuted} alignSelf="center" height={2}>
                      ...
                    </text>
                  </Show>
                  <diff
                    diff={hunk}
                    view={view()}
                    filetype={ft()}
                    syntaxStyle={syntax()}
                    showLineNumbers={true}
                    width="100%"
                    wrapMode={ctx.diffWrapMode()}
                    fg={theme.text}
                    addedBg={theme.diffAddedBg}
                    removedBg={theme.diffRemovedBg}
                    contextBg={theme.diffContextBg}
                    addedSignColor={theme.diffHighlightAdded}
                    removedSignColor={theme.diffHighlightRemoved}
                    lineNumberFg={theme.diffLineNumber}
                    lineNumberBg={theme.diffContextBg}
                    addedLineNumberBg={theme.diffAddedLineNumberBg}
                    removedLineNumberBg={theme.diffRemovedLineNumberBg}
                  />
                </>
              )}
            </For>
          </box>
          <Diagnostics diagnostics={props.metadata.diagnostics} filePath={props.input.filePath ?? ""} />
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon={icons.arrowLeft} pending="Preparing edit..." complete={props.input.filePath} part={props.part}>
          Edit {pathFormatter.format(props.input.filePath)} {input({ replaceAll: props.input.replaceAll })}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function ApplyPatch(props: ToolProps<typeof ApplyPatchTool>) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()

  const files = createMemo(() => props.metadata.files ?? [])

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    return ctx.width > 120 ? "split" : "unified"
  })

  function Diff(p: { diff: string; filePath: string }) {
    const hunks = createMemo(() => splitDiffHunks(p.diff))
    return (
      <box paddingLeft={1} flexDirection="column">
        <For each={hunks()}>
          {(hunk, i) => (
            <>
              <Show when={i() > 0}>
                <text fg={theme.textMuted} alignSelf="center" height={2}>
                  ...
                </text>
              </Show>
              <diff
                diff={hunk}
                view={view()}
                filetype={filetype(p.filePath)}
                syntaxStyle={syntax()}
                showLineNumbers={true}
                width="100%"
                wrapMode={ctx.diffWrapMode()}
                fg={theme.text}
                addedBg={theme.diffAddedBg}
                removedBg={theme.diffRemovedBg}
                contextBg={theme.diffContextBg}
                addedSignColor={theme.diffHighlightAdded}
                removedSignColor={theme.diffHighlightRemoved}
                lineNumberFg={theme.diffLineNumber}
                lineNumberBg={theme.diffContextBg}
                addedLineNumberBg={theme.diffAddedLineNumberBg}
                removedLineNumberBg={theme.diffRemovedLineNumberBg}
              />
            </>
          )}
        </For>
      </box>
    )
  }

  function title(file: { type: string; relativePath: string; filePath: string; deletions: number }) {
    if (file.type === "delete") return "# Deleted " + file.relativePath
    if (file.type === "add") return "# Created " + file.relativePath
    if (file.type === "move") return "# Moved " + pathFormatter.format(file.filePath) + " → " + file.relativePath
    return "← Patched " + file.relativePath
  }

  return (
    <Switch>
      <Match when={files().length > 0}>
        <For each={files()}>
          {(file) => (
            <BlockTool title={title(file)} part={props.part}>
              <Show
                when={file.type !== "delete"}
                fallback={
                  <text fg={theme.diffRemoved}>
                    -{file.deletions} line{file.deletions !== 1 ? "s" : ""}
                  </text>
                }
              >
                <Diff diff={file.patch} filePath={file.filePath} />
                <Diagnostics diagnostics={props.metadata.diagnostics} filePath={file.movePath ?? file.filePath} />
              </Show>
            </BlockTool>
          )}
        </For>
      </Match>
      <Match when={true}>
        <InlineTool icon="%" pending="Preparing patch..." complete={false} part={props.part}>
          Patch
        </InlineTool>
      </Match>
    </Switch>
  )
}

function TodoWrite(props: ToolProps<typeof TodoWriteTool>) {
  return (
    <Switch>
      <Match when={props.metadata.todos?.length}>
        <BlockTool title="# Todos" part={props.part}>
          <box>
            <For each={props.input.todos ?? []}>
              {(todo) => <TodoItem status={todo.status} content={todo.content} />}
            </For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon={icons.settings} pending="Updating todos..." complete={false} part={props.part}>
          Updating todos...
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Question(props: ToolProps<typeof QuestionTool>) {
  const { theme } = useTheme()
  const count = createMemo(() => props.input.questions?.length ?? 0)

  function format(answer?: ReadonlyArray<string>) {
    if (!answer?.length) return "(no answer)"
    return answer.join(", ")
  }

  return (
    <Switch>
      <Match when={props.metadata.answers}>
        <BlockTool title="# Questions" part={props.part}>
          <box gap={1}>
            <For each={props.input.questions ?? []}>
              {(q, i) => (
                <box flexDirection="column">
                  <text fg={theme.textMuted}>{q.question}</text>
                  <text fg={theme.text}>{format(props.metadata.answers?.[i()])}</text>
                </box>
              )}
            </For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon={icons.arrowRight} pending="Asking questions..." complete={count()} part={props.part}>
          Asked {count()} question{count() !== 1 ? "s" : ""}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Skill(props: ToolProps<typeof SkillTool>) {
  return (
    <InlineTool icon={icons.arrowRight} pending="Loading skill..." complete={props.input.name} part={props.part}>
      Skill "{props.input.name}"
    </InlineTool>
  )
}

function Diagnostics(props: { diagnostics?: Record<string, Record<string, any>[]>; filePath: string }) {
  const { theme } = useTheme()
  const errors = createMemo(() => {
    const normalized = Filesystem.normalizePath(props.filePath)
    const arr = props.diagnostics?.[normalized] ?? []
    return arr.filter((x) => x.severity === 1).slice(0, 3)
  })

  return (
    <Show when={errors().length}>
      <box>
        <For each={errors()}>
          {(diagnostic) => (
            <text fg={theme.error}>
              Error [{diagnostic.range.start.line + 1}:{diagnostic.range.start.character + 1}] {diagnostic.message}
            </text>
          )}
        </For>
      </box>
    </Show>
  )
}

function input(input: Record<string, any>, omit?: string[]): string {
  const primitives = Object.entries(input).filter(([key, value]) => {
    if (omit?.includes(key)) return false
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  })
  if (primitives.length === 0) return ""
  return `[${primitives.map(([key, value]) => `${key}=${value}`).join(", ")}]`
}

function filetype(input?: string) {
  if (!input) return "none"
  const ext = path.extname(input)
  const language = LANGUAGE_EXTENSIONS[ext]
  if (["typescriptreact", "javascriptreact", "javascript"].includes(language)) return "typescript"
  return language
}
