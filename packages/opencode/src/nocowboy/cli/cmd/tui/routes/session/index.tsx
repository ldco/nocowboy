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
import { sessionScope, use } from "./context"
import { TrimmedHistoryRow, UserMessage as UserMessageView } from "./message/user"
import { AssistantMessage as AssistantMessageView } from "./message/assistant"
import { sessionCompactCommands, sessionShareCommands } from "./commands/session"
import { sessionInfoCommands } from "./commands/session-info"
import { revertCommands, scrollCommands } from "./commands/history"
import { navigateCommands } from "./commands/navigate"
import { childCommands, detailCommands, visibilityCommands } from "./commands/view"
import { answerCommands } from "./commands/messages"
import { copySessionCommands, exportSessionCommands } from "./commands/transcript"
import { createSessionActions } from "./session-actions"
import { createSessionProcess } from "./session-process"
import { ToolPart as ToolPartView } from "./tools"
import { useProject } from "@tui/context/project"
import { useSync } from "@tui/context/sync"
import { dueRefetches, visibleTrimmedIDs } from "@tui/context/part-window"
import { useEvent } from "@tui/context/event"
import { SplitBorder } from "@tui/component/border"
import { MessageID, PartID } from "@/session/schema"
import { Spinner } from "@tui/component/spinner"
import { selectedForeground, useTheme } from "@tui/context/theme"
import {
  BoxRenderable,
  CliRenderEvents,
  ScrollBoxRenderable,
  addDefaultParsers,
  TextAttributes,
  RGBA,
} from "@opentui/core"
import type { KeyEvent } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { Prompt, type PromptRef } from "@/nocowboy/cli/cmd/tui/component/prompt"
import type {
  AssistantMessage,
  Message,
  Part,
  Provider,
  ToolPart,
  UserMessage,
  TextPart,
  ReasoningPart,
} from "@nocowboy/sdk/v2"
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
import { GO_UPSELL_WINDOW, goUpsellKeys, sessionBindingCommands } from "./session-promo"
import { createSessionState } from "./session-state"
import { createSessionSync } from "./session-sync"
import { watchSessionUpsell } from "./session-upsell"
import { bindSessionExit } from "./session-exit"
import { PathFormatterProvider, usePathFormatter } from "@tui/context/path-format"

addDefaultParsers(parsers.parsers)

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
  const session = createMemo(() => (route.sessionID ? sync.session.get(route.sessionID) : undefined))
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
    return messages().findLast((x) => x.role === "assistant" && !("completed" in x.time && x.time.completed))?.id
  })

  const lastAssistant = createMemo(() => {
    return messages().findLast((x) => x.role === "assistant")
  })

  const {
    collapsed,
    setCollapsed,
    dimensions,
    sidebar,
    setSidebar,
    sidebarOpen,
    setSidebarOpen,
    conceal,
    setConceal,
    thinking,
    thinkingMode,
    showThinking,
    timestamps,
    setTimestamps,
    showDetails,
    setShowDetails,
    showAssistantMetadata,
    setShowAssistantMetadata,
    showScrollbar,
    setShowScrollbar,
    diffWrapMode,
    showGenericToolOutput,
    setShowGenericToolOutput,
    wide,
    sidebarVisible,
    showTimestamps,
    resize,
    contentWidth,
    providers,
    scrollAcceleration,
  } = createSessionState({ route, sync, kv, tuiConfig, session, messages })
  let resizeRow: any
  const toast = useToast()
  const sdk = useSDK()
  const editor = useEditorContext()

  const { processGroup } = createSessionProcess({ route, sync, sdk, project })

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
  const local = useLocal()
  createSessionSync({ route, sync, sdk, project, editor, toast, navigate, scroll: () => scroll })

  watchSessionUpsell({ route, event, kv, dialog })

  const exit = useExit()

  createEffect(() => {
    const title = Locale.truncate(session()?.title ?? "", 50)
    return exit.message.set(banner(title, session()?.id ?? "", UI.Style.TEXT_DIM).join("\n"))
  })

  bindSessionExit({ session, exit })

  const {
    findNextVisibleMessage,
    scrollToMessage,
    refetchVisibleTrimmed,
    toBottom,
    moveFirstChild,
    moveChild,
    childSessionHandler,
  } = createSessionActions({
    route,
    session,
    children,
    messages,
    sync,
    dialog,
    navigate,
    renderer,
    scroll: () => scroll,
  })

  const sessionOpsInput = {
    route,
    session,
    sync,
    sdk,
    dialog,
    toast,
    kv,
    local,
    scroll: () => scroll,
    prompt: () => prompt,
  }
  const viewInput = {
    route,
    session,
    dialog,
    navigate,
    sidebarVisible,
    setSidebar,
    setSidebarOpen,
    conceal,
    setConceal,
    showTimestamps,
    setTimestamps,
    thinking,
    thinkingMode,
    showDetails,
    setShowDetails,
    setShowScrollbar,
    showGenericToolOutput,
    setShowGenericToolOutput,
    moveFirstChild,
    moveChild,
    childSessionHandler,
  }
  const messageInput = {
    route,
    session,
    messages,
    sync,
    sdk,
    dialog,
    toast,
    renderer,
    cwd: () => process.cwd(),
    showThinking,
    showDetails,
    showAssistantMetadata,
  }

  const sessionCommandList = createMemo(() => [
    ...sessionShareCommands(sessionOpsInput),
    ...sessionInfoCommands(sessionOpsInput),
    ...sessionCompactCommands(sessionOpsInput),
    ...revertCommands({
      route,
      session,
      messages,
      sync,
      sdk,
      dialog,
      scroll: () => scroll,
      prompt: () => prompt,
      toBottom,
    }),
    ...scrollCommands({ route, session, sync, sdk, dialog, scroll: () => scroll, prompt: () => prompt }),
    ...navigateCommands({ route, session, messages, sync, dialog, scroll: () => scroll, scrollToMessage }),
    ...visibilityCommands(viewInput),
    ...detailCommands(viewInput),
    ...childCommands(viewInput),
    ...answerCommands(messageInput),
    ...copySessionCommands(messageInput),
    ...exportSessionCommands(messageInput),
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
      <sessionScope.Provider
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
                                <text fg={theme.textMuted}>{t("status.redoHint", { shortcut: redoShortcut() })}</text>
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
                          fallback={
                            <TrimmedHistoryRow message={message} onLoad={() => void sync.parts.ensure(message.id)} />
                          }
                        >
                          <UserMessageView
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
                                  if (m && "completed" in m.time && m.time.completed) setCollapsed(id, true)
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
                                  void sdk.client.session
                                    .prompt({
                                      sessionID: route.sessionID,
                                      ...model,
                                      messageID: MessageID.ascending(),
                                      agent: agent?.name ?? "",
                                      model,
                                      variant: local.model.variant.current(),
                                      parts: [{ id: PartID.ascending(), type: "text" as const, text: text.trim() }],
                                    })
                                    .catch(() => {})
                                }
                              }
                            }}
                          />
                        </Show>
                      </Match>
                      <Match when={message.role === "assistant"}>
                        <Show
                          when={!sync.data.trimmed[message.id]}
                          fallback={
                            <TrimmedHistoryRow message={message} onLoad={() => void sync.parts.ensure(message.id)} />
                          }
                        >
                          <Show
                            when={!collapsed[message.id] || !("completed" in message.time && message.time.completed)}
                          >
                            {/* nocowboy_change - collapse, never collapse pending */}
                            <AssistantMessageView
                              last={lastAssistant()?.id === message.id}
                              message={message as AssistantMessage}
                              parts={sync.data.part[message.id] ?? []}
                            />
                          </Show>
                        </Show>
                      </Match>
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
                          <VoiceButton
                            onResult={(text) => {
                              const cur = prompt?.current?.input ?? ""
                              prompt?.set({ input: cur + (cur ? "\n" : "") + text, parts: [] })
                            }}
                          />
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
      </sessionScope.Provider>
    </PathFormatterProvider>
  )
}
