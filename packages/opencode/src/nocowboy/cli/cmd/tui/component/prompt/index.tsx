import {
  BoxRenderable,
  RGBA,
  TextareaRenderable,
  MouseEvent,
  PasteEvent,
  decodePasteBytes,
  type KeyEvent,
  type Renderable,
} from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { createEffect, createMemo, onMount, createSignal, onCleanup, on, Show, Switch, Match } from "solid-js"
import "opentui-spinner/solid"
import path from "path"
import { fileURLToPath } from "url"
import { Filesystem } from "@/util/filesystem"
import { useLocal } from "@tui/context/local"
import { t } from "@tui/context/i18n"
import { tint, useTheme } from "@tui/context/theme"
import { EmptyBorder, SplitBorder } from "@tui/component/border"
import { Spinner } from "@tui/component/spinner"
import { useSDK } from "@tui/context/sdk"
import { useRoute } from "@tui/context/route"
import { useProject } from "@tui/context/project"
import { useSync } from "@tui/context/sync"
import { useEvent } from "@tui/context/event"
import { editorSelectionKey, useEditorContext, type EditorSelection } from "@tui/context/editor"
import { MessageID, PartID } from "@/session/schema"
import { createStore, produce, unwrap } from "solid-js/store"
import { usePromptHistory } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import type { PromptInfo, PromptRef } from "@tui/context/prompt"

export type { PromptInfo, PromptRef }
import { computePromptTraits } from "@/nocowboy/cli/cmd/tui/component/prompt/traits"
import { activeAgent } from "@/nocowboy/cli/cmd/tui/component/prompt/active-agent"
import { assign, sendFailureMessage } from "@/nocowboy/cli/cmd/tui/component/prompt/part"
import * as Log from "@nocowboy/core/util/log"
import { usePromptStash } from "@/nocowboy/cli/cmd/tui/component/prompt/stash"
import { runStatusKey } from "@/nocowboy/cli/cmd/tui/component/prompt/run-status"
import { DialogStash } from "@/nocowboy/cli/cmd/tui/component/dialog-stash"
import { DialogFilePicker } from "@/nocowboy/components/dialog-file-picker"
import { type AutocompleteRef, Autocomplete } from "@/nocowboy/cli/cmd/tui/component/prompt/autocomplete"
import { useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import * as Editor from "@tui/util/editor"
import { useExit } from "@tui/context/exit"
import * as Clipboard from "@tui/util/clipboard"
import type { AssistantMessage, FilePart, UserMessage } from "@nocowboy/sdk/v2"
import { TuiEvent } from "@tui/event"
import { iife } from "@/util/iife"
import { Locale } from "@/util/locale"
import { formatDuration } from "@/util/format"
import { createColors, createFrames } from "@tui/ui/spinner"
import { useDialog } from "@tui/ui/dialog"
import { DialogProvider as DialogProviderConnect } from "@/nocowboy/cli/cmd/tui/component/dialog-provider"
import { DialogAlert } from "@tui/ui/dialog-alert"
import { useToast } from "@tui/ui/toast"
import { useKV } from "@tui/context/kv"
import { createFadeIn } from "@tui/util/signal"
import { DialogSkill } from "@/nocowboy/cli/cmd/tui/component/dialog-skill"
import { DialogModel } from "@/nocowboy/cli/cmd/tui/component/dialog-model"
import { DialogAgent } from "@/nocowboy/cli/cmd/tui/component/dialog-agent"
import { DialogVariant } from "@/nocowboy/cli/cmd/tui/component/dialog-variant"
import {
  confirmWorkspaceFileChanges,
  openWorkspaceSelect,
  warpWorkspaceSession,
  type WorkspaceSelection,
} from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-create"
import { DialogWorkspaceUnavailable } from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-unavailable"
import { useArgs } from "@tui/context/args"
import { KiloSessionTuiSync } from "@/nocowboy/session/tui-sync"
import { slashMatches } from "@/nocowboy/cli/cmd/command-display"
import { Flag } from "@nocowboy/core/flag/flag"
import { type WorkspaceStatus } from "@/nocowboy/cli/cmd/tui/component/workspace-label"
import { useCommandPalette } from "@tui/context/command-palette"
import { useBindings, useCommandShortcut, useLeaderActive, useOpencodeKeymap } from "@tui/keymap"
import { useTuiConfig } from "@tui/context/tui-config"
import { isTurnAbortTimeout, turnAbortSignal } from "@/nocowboy/cli/cmd/tui/abort-turn" // nocowboy_change - bounded ESC abort

const promptLog = Log.create({ service: "prompt" })

export type PromptProps = {
  sessionID?: string
  workspaceID?: string
  visible?: boolean
  disabled?: boolean
  onSubmit?: () => void
  ref?: (ref: PromptRef | undefined) => void
  hint?: JSX.Element
  right?: JSX.Element
  showPlaceholder?: boolean
  placeholders?: {
    normal?: string[]
    shell?: string[]
  }
}



const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
})

const DRAFT_RETENTION_MIN_CHARS = 20

/** Media attachments above this size are refused: base64 adds ~33% and the
 *  encode runs synchronously on the TUI thread. */
const ATTACH_MAX_BYTES = 25 * 1024 * 1024

/** Shared classification for the clipboard paste and the file picker. */
function classifyAttachment(mime: string | undefined): "svg" | "media" | "text" {
  if (mime === "image/svg+xml") return "svg"
  if (mime && (mime.startsWith("image/") || mime === "application/pdf")) return "media"
  return "text"
}

/** A text body large enough to be collapsed instead of inserted verbatim. */
function isLargeText(text: string): boolean {
  return (text.match(/\n/g)?.length ?? 0) + 1 >= 5 || text.length > 800
}

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function randomIndex(count: number) {
  if (count <= 0) return 0
  return Math.floor(Math.random() * count)
}

function fadeColor(color: RGBA, alpha: number) {
  return RGBA.fromValues(color.r, color.g, color.b, color.a * alpha)
}

function hasEditorRangeSelection(selection: EditorSelection["ranges"][number]) {
  return (
    selection.selection.start.line !== selection.selection.end.line ||
    selection.selection.start.character !== selection.selection.end.character
  )
}

function getEditorRangeLabel(selection: EditorSelection["ranges"][number]) {
  if (!hasEditorRangeSelection(selection)) return
  if (selection.selection.start.line === selection.selection.end.line) return `#${selection.selection.start.line}`
  return `#${selection.selection.start.line}-${selection.selection.end.line}`
}

function formatEditorContext(selection: EditorSelection) {
  const selected = selection.ranges.filter(hasEditorRangeSelection)
  if (selected.length === 0)
    return `<system-reminder>Note: The user opened the file "${selection.filePath}". This may or may not be relevant to the current task.</system-reminder>\n`

  const ranges = selected.map((range, index) => {
    const prefix = selected.length > 1 ? `Selection ${index + 1}: ` : ""
    return `Note: The user selected ${prefix}${getEditorRangeLabel(range)} from "${selection.filePath}". \`\`\`${range.text}\`\`\`\n\n`
  })

  return `<system-reminder>${ranges.join("\n")} This may or may not be relevant to the current task.</system-reminder>\n`
}

let stashed: { prompt: PromptInfo; cursor: number } | undefined

export function Prompt(props: PromptProps) {
  let input: TextareaRenderable
  let anchor: BoxRenderable
  let systemRow: BoxRenderable | undefined
  const [systemRowWidth, setSystemRowWidth] = createSignal(0)
  const [inputTarget, setInputTarget] = createSignal<TextareaRenderable | undefined>()

  const leader = useLeaderActive()
  const local = useLocal()
  const args = useArgs()
  const sdk = useSDK()
  const editor = useEditorContext()
  const route = useRoute()
  const project = useProject()
  const sync = useSync()
  const tuiConfig = useTuiConfig()
  const dialog = useDialog()
  const toast = useToast()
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
  const history = usePromptHistory()
  const stash = usePromptStash()
  const command = useCommandPalette()
  const keymap = useOpencodeKeymap()
  const agentShortcut = useCommandShortcut("agent.cycle")
  const paletteShortcut = useCommandShortcut("command.palette.show")
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const { theme, syntax } = useTheme()
  const kv = useKV()
  const animationsEnabled = createMemo(() => kv.get("animations_enabled", true))
  const list = createMemo(() => props.placeholders?.normal ?? [])
  const shell = createMemo(() => props.placeholders?.shell ?? [])
  const fileContextEnabled = createMemo(() => kv.get("file_context_enabled", true))
  const [dismissedEditorSelectionKey, setDismissedEditorSelectionKey] = createSignal<string>()
  const editorContext = createMemo(() => {
    const selection = fileContextEnabled() ? editor.selection() : undefined
    if (!selection) return
    return editorSelectionKey(selection) === dismissedEditorSelectionKey() ? undefined : selection
  })
  const editorPath = createMemo(() => editorContext()?.filePath)
  const editorSelectionLabel = createMemo(() => {
    const ranges = editorContext()?.ranges
    if (!ranges) return
    const first = ranges.find(hasEditorRangeSelection) ?? ranges[0]
    if (!first) return
    return [getEditorRangeLabel(first), ranges.length > 1 ? `+${ranges.length - 1}` : undefined]
      .filter(Boolean)
      .join(" ")
  })
  const editorFileLabel = createMemo(() => {
    const value = editorPath()
    if (!value) return
    const filename = path.basename(value)
    const file = /^index\.[^./]+$/.test(filename)
      ? [path.basename(path.dirname(value)), filename].filter(Boolean).join("/")
      : filename
    return `${file.split(path.sep).join("/")}${editorSelectionLabel() ?? ""}`
  })
  const editorFileLabelDisplay = createMemo(() => {
    const file = editorFileLabel()
    if (!file) return
    return Locale.truncateMiddle(file, Math.max(12, Math.min(48, Math.floor(dimensions().width / 3))))
  })
  const editorContextLabelState = createMemo(() => editor.labelState())
  const [auto, setAuto] = createSignal<AutocompleteRef>()
  const [workspaceSelection, setWorkspaceSelection] = createSignal<WorkspaceSelection>()
  const [workspaceCreating, setWorkspaceCreating] = createSignal(false)
  const [workspaceCreatingDots, setWorkspaceCreatingDots] = createSignal(3)
  const [warpNotice, setWarpNotice] = createSignal<string>()
  const [cursorVersion, setCursorVersion] = createSignal(0)
  const currentProviderLabel = createMemo(() => local.model.parsed().provider)
  const hasRightContent = createMemo(() => Boolean(props.right))
  const defaultWorkspaceID = createMemo(() => props.workspaceID ?? project.workspace.current())

  function selectWorkspace(selection: WorkspaceSelection | undefined) {
    setWorkspaceSelection(selection)
  }

  function setCreatingWorkspace(creating: boolean) {
    setWorkspaceCreating(creating)
  }

  function showWarpNotice(name: string) {
    setWarpNotice(`Warped to ${name}`)
    setTimeout(() => setWarpNotice(undefined), 4000)
  }

  async function createWorkspace(selection: Extract<WorkspaceSelection, { type: "new" }>) {
    setCreatingWorkspace(true)
    const result = await sdk.client.experimental.workspace
      .create({ type: selection.workspaceType, branch: null })
      .catch(() => undefined)
    if (result == undefined || result.error || !result.data) {
      selectWorkspace(undefined)
      setCreatingWorkspace(false)
      toast.show({
        message: "Creating workspace failed",
        variant: "error",
      })
      return
    }

    await project.workspace.sync()
    const workspace = result.data
    selectWorkspace({
      type: "existing",
      workspaceID: workspace.id,
      workspaceType: workspace.type,
      workspaceName: workspace.name,
    })
    setCreatingWorkspace(false)
    return workspace
  }

  async function warpSession(selection: WorkspaceSelection) {
    if (!props.sessionID) {
      selectWorkspace(selection)
      dialog.clear()
      if (selection.type === "new") void createWorkspace(selection)
      return
    }
    const sourceWorkspaceID = project.workspace.current()
    const copyChanges = await confirmWorkspaceFileChanges({ dialog, sdk, sourceWorkspaceID })
    if (copyChanges === undefined) return
    selectWorkspace(selection)
    dialog.clear()

    const workspace =
      selection.type === "none"
        ? { id: null, name: "local project" }
        : selection.type === "existing"
          ? { id: selection.workspaceID, name: selection.workspaceName }
          : await createWorkspace(selection)
    if (!workspace) return

    const warped = await warpWorkspaceSession({
      dialog,
      sdk,
      sync,
      project,
      toast,
      sourceWorkspaceID,
      workspaceID: workspace.id,
      sessionID: props.sessionID,
      copyChanges,
    })
    if (warped) showWarpNotice(workspace.name)
  }

  createEffect(() => {
    if (!workspaceCreating()) {
      setWorkspaceCreatingDots(3)
      return
    }
    const timer = setInterval(() => setWorkspaceCreatingDots((dots) => (dots % 3) + 1), 1000)
    onCleanup(() => clearInterval(timer))
  })

  function promptModelWarning() {
    toast.show({
      variant: "warning",
      message: "Connect a provider to send prompts",
      duration: 3000,
    })
    if (sync.data.provider.length === 0) {
      dialog.replace(() => <DialogProviderConnect />)
    }
  }

  function dismissEditorContext() {
    setDismissedEditorSelectionKey(editorSelectionKey(editorContext()))
    editor.clearSelection()
  }
  const fileStyleId = syntax().getStyleId("extmark.file")!
  const agentStyleId = syntax().getStyleId("extmark.agent")!
  const pasteStyleId = syntax().getStyleId("extmark.paste")!
  let promptPartTypeId = 0
  const event = useEvent()

  event.on(TuiEvent.PromptAppend.type, (evt) => {
    if (!input || input.isDestroyed) return
    input.insertText(evt.properties.text)
    setTimeout(() => {
      // setTimeout is a workaround and needs to be addressed properly
      if (!input || input.isDestroyed) return
      input.getLayoutNode().markDirty()
      input.gotoBufferEnd()
      renderer.requestRender()
    }, 0)
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    if (props.disabled) input.cursorColor = theme.backgroundElement
    if (!props.disabled) input.cursorColor = theme.text
  })

  const lastUserMessage = createMemo(() => {
    if (!props.sessionID) return undefined
    const messages = sync.data.message[props.sessionID]
    if (!messages) return undefined
    return messages.findLast((m): m is UserMessage => m.role === "user")
  })

  const usage = createMemo(() => {
    if (!props.sessionID) return
    const msg = sync.data.message[props.sessionID] ?? []
    const last = msg.findLast((item): item is AssistantMessage => item.role === "assistant" && item.tokens.output > 0)
    if (!last) return

    const tokens =
      last.tokens.input + last.tokens.output + last.tokens.reasoning + last.tokens.cache.read + last.tokens.cache.write
    if (tokens <= 0) return

    const model = sync.data.provider.find((item) => item.id === last.providerID)?.models[last.modelID]
    const pct = model?.limit.context ? `${Math.round((tokens / model.limit.context) * 100)}%` : undefined
    const tokenStr = tokens >= 1000000 ? `${(tokens / 1000000).toFixed(2)}M` : tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}K` : `${tokens}`
    return { context: pct ? `${tokenStr} (${pct})` : tokenStr }
  })

  const [store, setStore] = createStore<{
    prompt: PromptInfo
    mode: "normal" | "shell"
    extmarkToPartIndex: Map<number, number>
    interrupt: number
    exitPress: number
    placeholder: number
  }>({
    placeholder: randomIndex(list().length),
    prompt: {
      input: "",
      parts: [],
    },
    mode: "normal",
    extmarkToPartIndex: new Map(),
    interrupt: 0,
    exitPress: 0,
  })

  // The system row is measured, not derived from the terminal width: the
  // prompt can sit beside a sidebar, so the terminal width overestimates the
  // space available for the message. An explicit message width is what makes
  // `truncate` cut the text with «…» instead of pushing the ESC hint out.
  const systemLabel = createMemo(() => t("status.system"))
  const systemEsc = createMemo(() => (store.interrupt > 0 ? t("status.interruptAgain") : t("status.interrupt")))
  const systemMessageWidth = createMemo(() => {
    const row = systemRowWidth() || dimensions().width
    const label = Bun.stringWidth(systemLabel())
    // The row is: paddingLeft(1) + label + gap(1) + message. The run status
    // (spinner / «Думаю…» / esc) now lives on the token row above, so the
    // message does not reserve room for it any more.
    return Math.max(1, row - 2 - label)
  })

  createEffect(
    on(
      () => props.sessionID,
      () => {
        setStore("placeholder", randomIndex(list().length))
      },
      { defer: true },
    ),
  )

  let syncedKey: string | undefined
  createEffect(() => {
    const sessionID = props.sessionID
    const msg = lastUserMessage()
    if (!sessionID || !msg) return
    const parts = sync.data.part[msg.id]
    if (!parts) return
    if (!KiloSessionTuiSync.model({ role: msg.role, parts })) return

    const key = [sessionID, msg.id].join(":")
    if (key === syncedKey) return
    syncedKey = key

    // Only set agent if it's a primary agent (not a subagent)
    const primary = local.agent.list().find((x) => x.name === msg.agent)
    if (msg.agent && primary) {
      // Keep command line --agent if specified.
      if (!args.agent) local.agent.set(msg.agent)
      if (msg.model && !primary.model && !args.agent) {
        local.model.set(msg.model)
        local.model.variant.set(msg.model.variant)
      }
    }
  })

  const promptCommands = createMemo(() =>
    [
      {
        title: "Clear prompt",
        name: "prompt.clear",
        category: "Prompt",
        hidden: true,
        run: () => {
          clearPrompt()
          dialog.clear()
        },
      },
      {
        title: "Submit prompt",
        name: "prompt.submit",
        category: "Prompt",
        hidden: true,
        run: async () => {
          if (!input.focused) return
          const handled = await submit()
          if (!handled) return

          dialog.clear()
        },
      },
      {
        title: "Remove editor context",
        name: "prompt.editor_context.clear",
        category: "Prompt",
        enabled: Boolean(editorContext()),
        run: () => {
          dismissEditorContext()
          dialog.clear()
        },
      },
      {
        title: "Paste",
        name: "prompt.paste",
        category: "Prompt",
        hidden: true,
        run: async (ctx: CommandContext<Renderable, KeyEvent>) => {
          ctx.event.preventDefault()
          ctx.event.stopPropagation()
          const content = await Clipboard.read()
          if (content?.mime.startsWith("image/")) {
            await pasteAttachment({
              filename: "clipboard",
              mime: content.mime,
              content: content.data,
            })
            return
          }
          if (content?.mime === "text/plain") {
            await pasteInputText(content.data)
          }
        },
      },
      {
        title: "Attach file",
        name: "prompt.attach",
        category: "Prompt",
        slashName: "attach",
        run: async () => {
          dialog.replace(() => (
            <DialogFilePicker
              onPick={(filepath) => {
                void attachPath(filepath)
              }}
            />
          ))
        },
      },
      {
        title: "Interrupt session",
        name: "session.interrupt",
        category: "Session",
        hidden: true,
        // No `enabled: status !== idle`: the stuck case is exactly a session the
        // server already reports idle while a persisted tool part still spins.
        // ESC must be able to reach the abort/settle path in that state too.
        run: () => {
          if (auto()?.visible) return
          // Do NOT gate on input.focused: while a long tool runs the human is
          // often reading the transcript, and ESC must still stop the turn.
          // Dialog/autocomplete states are already handled by the key matcher.
          // TODO: this should be its own command
          if (store.mode === "shell") {
            setStore("mode", "normal")
            return
          }
          if (!props.sessionID) return

          setStore("interrupt", store.interrupt + 1)

          setTimeout(() => {
            setStore("interrupt", 0)
          }, 5000)

          if (store.interrupt >= 2) {
            setStore("interrupt", 0)
            const sessionID = props.sessionID
            void sdk.client.session
              .abort({ sessionID }, { signal: turnAbortSignal() })
              .then(() => {
                toast.show({ variant: "info", message: t("status.interruptStopped") })
              })
              .catch((error: unknown) => {
                toast.show({
                  variant: "error",
                  message: isTurnAbortTimeout(error)
                    ? t("status.interruptTimeout")
                    : error instanceof Error
                      ? error.message
                      : t("status.interruptFailed"),
                })
              })
          }
          dialog.clear()
        },
      },
      {
        title: "Open editor",
        category: "Session",
        name: "prompt.editor",
        slashName: "editor",
        run: async () => {
          dialog.clear()

          // replace summarized text parts with the actual text
          const text = store.prompt.parts
            .filter((p) => p.type === "text")
            .reduce((acc, p) => {
              if (!p.source) return acc
              return acc.replace(p.source.text.value, p.text)
            }, store.prompt.input)

          const nonTextParts = store.prompt.parts.filter((p) => p.type !== "text")

          const value = text
          const content = await Editor.open({ value, renderer })
          if (!content) return

          input.setText(content)

          // Update positions for nonTextParts based on their location in new content
          // Filter out parts whose virtual text was deleted
          // this handles a case where the user edits the text in the editor
          // such that the virtual text moves around or is deleted
          const updatedNonTextParts = nonTextParts
            .map((part) => {
              let virtualText = ""
              if (part.type === "file" && part.source?.text) {
                virtualText = part.source.text.value
              } else if (part.type === "agent" && part.source) {
                virtualText = part.source.value
              }

              if (!virtualText) return part

              const newStart = content.indexOf(virtualText)
              // if the virtual text is deleted, remove the part
              if (newStart === -1) return null

              const newEnd = newStart + virtualText.length

              if (part.type === "file" && part.source?.text) {
                return {
                  ...part,
                  source: {
                    ...part.source,
                    text: {
                      ...part.source.text,
                      start: newStart,
                      end: newEnd,
                    },
                  },
                }
              }

              if (part.type === "agent" && part.source) {
                return {
                  ...part,
                  source: {
                    ...part.source,
                    start: newStart,
                    end: newEnd,
                  },
                }
              }

              return part
            })
            .filter((part) => part !== null)

          setStore("prompt", {
            input: content,
            // keep only the non-text parts because the text parts were
            // already expanded inline
            parts: updatedNonTextParts,
          })
          restoreExtmarksFromParts(updatedNonTextParts)
          input.cursorOffset = Bun.stringWidth(content)
        },
      },
      {
        title: "Skills",
        name: "prompt.skills",
        category: "Prompt",
        slashName: "skills",
        run: () => {
          dialog.replace(() => (
            <DialogSkill
              onSelect={(skill) => {
                input.setText(`/${skill} `)
                setStore("prompt", {
                  input: `/${skill} `,
                  parts: [],
                })
                input.gotoBufferEnd()
              }}
            />
          ))
        },
      },
      {
        title: "Warp",
        desc: "Change the workspace for the session",
        name: "workspace.set",
        category: "Session",
        enabled: Flag.NOCOWBOY_EXPERIMENTAL_WORKSPACES,
        slashName: "warp",
        run: () => {
          void openWorkspaceSelect({
            dialog,
            sdk,
            sync,
            project,
            toast,
            onSelect: (selection) => {
              void warpSession(selection)
            },
          })
        },
      },
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    })),
  )

  useBindings(() => ({
    commands: promptCommands(),
  }))

  useBindings(() => ({
    enabled: command.matcher,
    bindings: tuiConfig.keybinds.gather("prompt.palette", [
      "prompt.submit",
      "prompt.editor",
      "prompt.editor_context.clear",
      "prompt.stash",
      "prompt.stash.pop",
      "prompt.stash.list",
      "workspace.set",
    ]),
  }))

  const ref: PromptRef = {
    get focused() {
      return input.focused
    },
    get current() {
      return store.prompt
    },
    focus() {
      input.focus()
    },
    blur() {
      input.blur()
    },
    set(prompt) {
      input.setText(prompt.input)
      setStore("prompt", prompt)
      restoreExtmarksFromParts(prompt.parts)
      input.gotoBufferEnd()
    },
    reset() {
      input.clear()
      input.extmarks.clear()
      setStore("prompt", {
        input: "",
        parts: [],
      })
      setStore("extmarkToPartIndex", new Map())
    },
    submit() {
      void submit()
    },
  }

  onMount(() => {
    const saved = stashed
    stashed = undefined
    if (store.prompt.input) return
    if (saved && saved.prompt.input) {
      input.setText(saved.prompt.input)
      setStore("prompt", saved.prompt)
      restoreExtmarksFromParts(saved.prompt.parts)
      input.cursorOffset = saved.cursor
    }
  })

  onCleanup(() => {
    if (store.prompt.input) {
      stashed = { prompt: unwrap(store.prompt), cursor: input.cursorOffset }
    }
    setInputTarget(undefined)
    props.ref?.(undefined)
  })

  createEffect(() => {
    if (props.visible === false || props.disabled) {
      auto()?.dismiss()
    }
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    if (props.visible === false || dialog.stack.length > 0) {
      if (input.focused) {
        // A dialog in the stack takes the keyboard: every later keystroke and
        // paste goes to it, not to the prompt. Record it, so a silent "the TUI
        // ignores me" report has a trace instead of 42 minutes of nothing.
        if (dialog.stack.length > 0) promptLog.info("prompt blurred by a dialog", { dialogs: dialog.stack.length })
        input.blur()
      }
      return
    }

    // Slot/plugin updates can remount the background prompt while a dialog is open.
    // Keep focus with the dialog and let the prompt reclaim it after the dialog closes.
    if (!input.focused) {
      promptLog.info("prompt regained focus")
      input.focus()
    }
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    input.traits = {
      ...input.traits,
      ...computePromptTraits({
        mode: store.mode,
        autocompleteVisible: !!auto()?.visible,
      }),
    }
  })

  function restoreExtmarksFromParts(parts: PromptInfo["parts"]) {
    input.extmarks.clear()
    setStore("extmarkToPartIndex", new Map())

    parts.forEach((part, partIndex) => {
      let start = 0
      let end = 0
      let virtualText = ""
      let styleId: number | undefined

      if (part.type === "file" && part.source?.text) {
        start = part.source.text.start
        end = part.source.text.end
        virtualText = part.source.text.value
        styleId = fileStyleId
      } else if (part.type === "agent" && part.source) {
        start = part.source.start
        end = part.source.end
        virtualText = part.source.value
        styleId = agentStyleId
      } else if (part.type === "text" && part.source?.text) {
        start = part.source.text.start
        end = part.source.text.end
        virtualText = part.source.text.value
        styleId = pasteStyleId
      }

      if (virtualText) {
        const extmarkId = input.extmarks.create({
          start,
          end,
          virtual: true,
          styleId,
          typeId: promptPartTypeId,
        })
        setStore("extmarkToPartIndex", (map: Map<number, number>) => {
          const newMap = new Map(map)
          newMap.set(extmarkId, partIndex)
          return newMap
        })
      }
    })
  }

  function syncExtmarksWithPromptParts() {
    const allExtmarks = input.extmarks.getAllForTypeId(promptPartTypeId)
    setStore(
      produce((draft) => {
        const newMap = new Map<number, number>()
        const newParts: typeof draft.prompt.parts = []

        for (const extmark of allExtmarks) {
          const partIndex = draft.extmarkToPartIndex.get(extmark.id)
          if (partIndex !== undefined) {
            const part = draft.prompt.parts[partIndex]
            if (part) {
              if (part.type === "agent" && part.source) {
                part.source.start = extmark.start
                part.source.end = extmark.end
              } else if (part.type === "file" && part.source?.text) {
                part.source.text.start = extmark.start
                part.source.text.end = extmark.end
              } else if (part.type === "text" && part.source?.text) {
                part.source.text.start = extmark.start
                part.source.text.end = extmark.end
              }
              newMap.set(extmark.id, newParts.length)
              newParts.push(part)
            }
          }
        }

        draft.extmarkToPartIndex = newMap
        draft.prompt.parts = newParts
      }),
    )
  }

  const stashCommands = createMemo(() =>
    [
      {
        title: "Stash prompt",
        name: "prompt.stash",
        category: "Prompt",
        enabled: !!store.prompt.input,
        run: () => {
          if (!store.prompt.input) return
          stash.push({
            input: store.prompt.input,
            parts: store.prompt.parts,
          })
          input.extmarks.clear()
          input.clear()
          setStore("prompt", { input: "", parts: [] })
          setStore("extmarkToPartIndex", new Map())
          dialog.clear()
        },
      },
      {
        title: "Stash pop",
        name: "prompt.stash.pop",
        category: "Prompt",
        enabled: stash.list().length > 0,
        run: () => {
          const entry = stash.pop()
          if (entry) {
            input.setText(entry.input)
            setStore("prompt", { input: entry.input, parts: entry.parts })
            restoreExtmarksFromParts(entry.parts)
            input.gotoBufferEnd()
          }
          dialog.clear()
        },
      },
      {
        title: "Stash list",
        name: "prompt.stash.list",
        category: "Prompt",
        enabled: stash.list().length > 0,
        run: () => {
          dialog.replace(() => (
            <DialogStash
              onSelect={(entry) => {
                input.setText(entry.input)
                setStore("prompt", { input: entry.input, parts: entry.parts })
                restoreExtmarksFromParts(entry.parts)
                input.gotoBufferEnd()
              }}
            />
          ))
        },
      },
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    })),
  )

  useBindings(() => ({
    commands: stashCommands(),
  }))

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !props.disabled,
      bindings: tuiConfig.keybinds.get("prompt.paste"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !props.disabled && store.prompt.input !== "",
      bindings: tuiConfig.keybinds.get("prompt.clear"),
    }
  })

  useBindings(() => ({
    target: inputTarget,
    enabled: inputTarget() !== undefined && !props.disabled && store.prompt.input === "",
    bindings: [
      {
        key: "ctrl+c",
        desc: "Exit application",
        group: "Prompt",
        cmd: (ctx: CommandContext<Renderable, KeyEvent>) => {
          ctx.event.preventDefault()
          ctx.event.stopPropagation()
          setStore("exitPress", store.exitPress + 1)
          setTimeout(() => setStore("exitPress", 0), 1000)
          if (store.exitPress >= 2) void exit()
        },
      },
    ],
  }))

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return (
          inputTarget() !== undefined &&
          !props.disabled &&
          store.mode === "normal" &&
          !auto()?.visible &&
          input?.visualCursor.offset === 0
        )
      })(),
      bindings: [
        {
          key: "!",
          desc: "Shell mode",
          group: "Prompt",
          cmd: () => {
            setStore("placeholder", randomIndex(shell().length))
            setStore("mode", "shell")
          },
        },
      ],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && store.mode === "shell",
      bindings: [{ key: "escape", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && store.mode === "shell" && input?.visualCursor.offset === 0
      })(),
      bindings: [{ key: "backspace", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !props.disabled && !auto()?.visible && input !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.previous",
          title: "Previous prompt history",
          category: "Prompt",
          run() {
            if (input.cursorOffset !== 0) {
              if (input.scrollY + input.visualCursor.visualRow === 0) input.cursorOffset = 0
              return false
            }

            const item = history.move(-1, input.plainText)
            if (!item) return false
            input.setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            restoreExtmarksFromParts(item.parts)
            input.cursorOffset = 0
          },
        },
      ],
      bindings: tuiConfig.keybinds.get("prompt.history.previous"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !props.disabled && !auto()?.visible && input !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.next",
          title: "Next prompt history",
          category: "Prompt",
          run() {
            if (input.cursorOffset !== input.plainText.length) {
              if (
                input.scrollY + input.visualCursor.visualRow ===
                Math.max(0, input.editorView.getTotalVirtualLineCount() - 1)
              )
                input.cursorOffset = input.plainText.length
              return false
            }

            const item = history.move(1, input.plainText)
            if (!item) return false
            input.setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            restoreExtmarksFromParts(item.parts)
            input.cursorOffset = input.plainText.length
          },
        },
      ],
      bindings: tuiConfig.keybinds.get("prompt.history.next"),
    }
  })

  let submitting = false
  async function submit() {
    // Prevent overlapping invocations (e.g. a double-pressed Enter, or the
    // input's native onSubmit racing another dispatch). Without this guard,
    // a second call slips past the empty-input check before the first call
    // clears `store.prompt.input`, then awaits its own `session.create` and
    // ultimately reads the now-empty store — sending a phantom empty prompt
    // to a freshly created session.
    if (submitting) return false
    submitting = true
    try {
      return await submitInner()
    } finally {
      submitting = false
    }
  }

  async function submitInner() {
    promptLog.info("prompt submit attempted", {
      sessionID: props.sessionID,
      input: store.prompt.input.length,
      parts: store.prompt.parts.length,
      dialogs: dialog.stack.length,
      focused: input?.focused ?? false,
    })
    setWarpNotice(undefined)

    // IME: double-defer may fire before onContentChange flushes the last
    // composed character (e.g. Korean hangul) to the store, so read
    // plainText directly and sync before any downstream reads.
    if (input && !input.isDestroyed && input.plainText !== store.prompt.input) {
      setStore("prompt", "input", input.plainText)
      syncExtmarksWithPromptParts()
    }
    const deferred = {
      disabled: props.disabled,
      workspaceCreating: workspaceCreating(),
      autopilot: auto()?.visible,
    }
    if (deferred.disabled || deferred.workspaceCreating || deferred.autopilot) {
      promptLog.info("prompt submit deferred", deferred)
      return false
    }
    if (!store.prompt.input) return false
    const agent = local.agent.current()
    if (!agent) {
      promptLog.warn("prompt submit dropped: no agent selected", { input: store.prompt.input.length })
      return false
    }
    const trimmed = store.prompt.input.trim()
    if (trimmed === "exit" || trimmed === "quit" || trimmed === ":q") {
      void exit()
      return true
    }
    const selectedModel = local.model.current()
    if (!selectedModel) {
      promptLog.warn("prompt submit dropped: no model selected", { input: store.prompt.input.length })
      void promptModelWarning()
      return false
    }

    // Refuse attachments the selected model cannot read. The server silently
    // replaces such parts with an "ERROR: Cannot read" text, so without this
    // check the prompt cleared and the attachment simply never reached the
    // model.
    const mediaParts = store.prompt.parts.filter(
      (part): part is Extract<PromptInfo["parts"][number], { type: "file" }> =>
        part.type === "file" && (part.mime?.startsWith("image/") || part.mime === "application/pdf"),
    )
    if (mediaParts.length > 0) {
      const provider = sync.data.provider.find((x) => x.id === selectedModel.providerID)
      const model = provider?.models?.[selectedModel.modelID]
      const capabilities = model?.capabilities?.input
      const blocked = capabilities
        ? mediaParts.find((part) =>
            part.mime === "application/pdf" ? capabilities.pdf === false : capabilities.image === false,
          )
        : undefined
      if (blocked) {
        const kind = blocked.mime === "application/pdf" ? "PDF" : "image"
        toast.show({
          variant: "error",
          message: `${provider?.name ?? selectedModel.providerID} / ${model?.name ?? selectedModel.modelID} does not accept ${kind} input. Choose a model that supports ${kind} attachments.`,
        })
        return false
      }
    }

    const workspaceSession = props.sessionID ? sync.session.get(props.sessionID) : undefined
    const workspaceID = workspaceSession?.workspaceID
    const workspaceStatus = workspaceID ? (project.workspace.status(workspaceID) ?? "error") : undefined
    if (props.sessionID && workspaceID && workspaceStatus !== "connected") {
      dialog.replace(() => (
        <DialogWorkspaceUnavailable
          onRestore={() => {
            void openWorkspaceSelect({
              dialog,
              sdk,
              sync,
              project,
              toast,
              onSelect: (selection) => {
                void warpSession(selection)
              },
            })
            return false
          }}
        />
      ))
      return false
    }

    const variant = local.model.variant.current()
    let sessionID = props.sessionID
    if (sessionID == null) {
      const workspace = workspaceSelection()
      const workspaceID = iife(() => {
        if (!workspace) return defaultWorkspaceID()
        if (workspace.type === "none") return undefined
        if (workspace.type === "existing") return workspace.workspaceID
        return undefined
      })

      const res = await sdk.client.session.create({
        workspace: workspaceID,
        agent: agent.name,
        model: {
          providerID: selectedModel.providerID,
          id: selectedModel.modelID,
          variant,
        },
      })

      if (res.error) {
        console.log("Creating a session failed:", res.error)

        toast.show({
          message: t("session.createFailedMessage"),
          variant: "error",
        })

        return true
      }

      sessionID = res.data.id
    }

    const messageID = MessageID.ascending()
    let inputText = store.prompt.input

    // Expand pasted text inline before submitting
    const allExtmarks = input.extmarks.getAllForTypeId(promptPartTypeId)
    const sortedExtmarks = allExtmarks.sort((a: { start: number }, b: { start: number }) => b.start - a.start)

    for (const extmark of sortedExtmarks) {
      const partIndex = store.extmarkToPartIndex.get(extmark.id)
      if (partIndex !== undefined) {
        const part = store.prompt.parts[partIndex]
        if (part?.type === "text" && part.text) {
          const before = inputText.slice(0, extmark.start)
          const after = inputText.slice(extmark.end)
          inputText = before + part.text + after
        }
      }
    }

    // Filter out text parts (pasted content) since they're now expanded inline
    const nonTextParts = store.prompt.parts.filter((part) => part.type !== "text")

    // Capture mode before it gets reset
    const currentMode = store.mode
    const editorSelection = editorContext()
    const editorParts =
      editorSelection && editor.labelState() === "pending"
        ? [
            {
              id: PartID.ascending(),
              type: "text" as const,
              text: formatEditorContext(editorSelection),
              synthetic: true,
              metadata: {
                kind: "editor_context",
                source: editorSelection.source ?? "editor",
                filePath: editorSelection.filePath,
                ranges: editorSelection.ranges,
              },
            },
          ]
        : []

    // Snapshot the prompt before the send so a rejected request can restore
    // it. Image attachments are validated on the server, which answers with an
    // empty 400 body; the old code ignored that result and kept the cleared
    // prompt, so the message vanished without a trace.
    const submitted = {
      input: store.prompt.input,
      // Shallow-copy the parts: base64 attachment URLs are immutable strings and
      // must not be duplicated on every send (up to ATTACH_MAX_BYTES each).
      // Only `source` is mutated in place by syncExtmarksWithPromptParts.
      parts: unwrap(store.prompt.parts).map((part) => ({
        ...part,
        source: part.source ? structuredClone(part.source) : undefined,
      })) as typeof store.prompt.parts,
    }

    function restoreSubmitted() {
      // The prompt may already be unmounted: a new session is created before the
      // send resolves and route.navigate fires after 50ms, while a rejected
      // first image can take longer than that to validate.
      if (!input || input.isDestroyed) return
      if (submitted.input === "" && submitted.parts.length === 0) return
      // Do not clobber text the user started typing after the send.
      if (store.prompt.input) return
      input.setText(submitted.input)
      setStore("prompt", { input: submitted.input, parts: submitted.parts })
      restoreExtmarksFromParts(submitted.parts)
      input.gotoBufferEnd()
    }

    function watchSend(request: Promise<{ response?: { ok: boolean; status: number } }>) {
      void request
        .then((result) => {
          const response = result.response
          if (!response || response.ok) return
          toast.show({
            variant: "error",
            message: sendFailureMessage({ status: response.status, parts: submitted.parts }),
          })
          // 4xx means the request was rejected before a message was created, so
          // restoring cannot duplicate an accepted prompt. 5xx may arrive after
          // the message was persisted; keep it in history for manual recovery.
          if (response.status < 500) restoreSubmitted()
        })
        .catch(() => {
          toast.show({
            variant: "error",
            message: sendFailureMessage({ parts: submitted.parts }),
          })
          restoreSubmitted()
        })
    }

    if (store.mode === "shell") {
      watchSend(
        sdk.client.session.shell({
          sessionID,
          agent: local.agent.current()?.name ?? "",
          model: {
            providerID: selectedModel.providerID,
            modelID: selectedModel.modelID,
          },
          command: inputText,
        }),
      )
      setStore("mode", "normal")
    } else if (
      inputText.startsWith("/") &&
      iife(() => {
        const firstLine = inputText.split("\n")[0]
        const command = firstLine.split(" ")[0].slice(1)
        return sync.data.command.some((x) => slashMatches(x, command))
      })
    ) {
      // Parse command from first line, preserve multi-line content in arguments
      const firstLineEnd = inputText.indexOf("\n")
      const firstLine = firstLineEnd === -1 ? inputText : inputText.slice(0, firstLineEnd)
      const [command, ...firstLineArgs] = firstLine.split(" ")
      const restOfInput = firstLineEnd === -1 ? "" : inputText.slice(firstLineEnd + 1)
      const args = firstLineArgs.join(" ") + (restOfInput ? "\n" + restOfInput : "")

      watchSend(
        sdk.client.session.command({
          sessionID,
          command: command.slice(1),
          arguments: args,
          agent: local.agent.current()?.name ?? "",
          model: `${selectedModel.providerID}/${selectedModel.modelID}`,
          messageID,
          variant,
          parts: nonTextParts
            .filter((x) => x.type === "file")
            .map((x) => ({
              id: PartID.ascending(),
              ...x,
            })),
        }),
      )
    } else {
      watchSend(
        sdk.client.session.prompt({
          sessionID,
          ...selectedModel,
          messageID,
          agent: local.agent.current()?.name ?? "",
          model: selectedModel,
          variant,
          parts: [
            ...editorParts,
            {
              id: PartID.ascending(),
              type: "text",
              text: inputText,
            },
            ...nonTextParts.map(assign),
          ],
        }),
      )
      if (editorParts.length > 0) editor.markSelectionSent()
    }
    toast.dismiss()
    history.append({
      ...store.prompt,
      mode: currentMode,
    })
    input.extmarks.clear()
    setStore("prompt", {
      input: "",
      parts: [],
    })
    setStore("extmarkToPartIndex", new Map())
    props.onSubmit?.()

    // temporary hack to make sure the message is sent
    if (!props.sessionID) {
      if (editorParts.length > 0) editor.preserveSelectionFromNewSession()
      setTimeout(() => {
        route.navigate({
          type: "session",
          sessionID,
        })
      }, 50)
    }
    input.clear()
    return true
  }
  const exit = useExit()

  function pasteText(text: string, virtualText: string) {
    const currentOffset = input.visualCursor.offset
    const extmarkStart = currentOffset
    const extmarkEnd = extmarkStart + virtualText.length

    input.insertText(virtualText + " ")

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId,
    })

    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push({
          type: "text" as const,
          text,
          source: {
            text: {
              start: extmarkStart,
              end: extmarkEnd,
              value: virtualText,
            },
          },
        })
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
  }

  async function pasteInputText(text: string) {
    const normalizedText = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    const pastedContent = normalizedText.trim()
    const filepath = iife(() => {
      const raw = pastedContent.replace(/^['"]+|['"]+$/g, "")
      if (raw.startsWith("file://")) {
        try {
          return fileURLToPath(raw)
        } catch { /* not a file path → paste as text */ }
      }
      if (process.platform === "win32") return raw
      return raw.replace(/\\(.)/g, "$1")
    })
    const isUrl = /^(https?):\/\//.test(filepath)
    if (!isUrl) {
      try {
        const mime = await Filesystem.mimeType(filepath)
        const filename = path.basename(filepath)
        const kind = classifyAttachment(mime)
        if (kind === "svg") {
          const content = await Filesystem.readText(filepath).catch(() => {})
          if (content) {
            pasteText(content, `[SVG: ${filename ?? "image"}]`)
            return
          }
        }
        if (kind === "media") {
          const size = await Filesystem.size(filepath).catch(() => 0)
          if (size > ATTACH_MAX_BYTES) {
            toast.show({
              variant: "error",
              message: `${filename ?? "attachment"} is ${formatBytes(size)} — media attachments must be under ${formatBytes(ATTACH_MAX_BYTES)}`,
            })
          } else {
            const content = await Filesystem.readArrayBuffer(filepath)
              .then((buffer) => Buffer.from(buffer).toString("base64"))
              .catch(() => {})
            if (content) {
              await pasteAttachment({
                filename,
                filepath,
                mime,
                content,
              })
              return
            }
          }
        }
      } catch { /* not a file path → paste as text */ }
    }

    if (
      isLargeText(pastedContent) &&
      kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary)
    ) {
      const lineCount = (pastedContent.match(/\n/g)?.length ?? 0) + 1
      pasteText(pastedContent, `[Pasted ~${lineCount} lines]`)
      return
    }

    input.insertText(normalizedText)

    setTimeout(() => {
      if (!input || input.isDestroyed) return
      input.getLayoutNode().markDirty()
      renderer.requestRender()
    }, 0)
  }

  async function pasteAttachment(file: { filename?: string; filepath?: string; content: string; mime: string }) {
    const currentOffset = input.visualCursor.offset
    const extmarkStart = currentOffset
    const pdf = file.mime === "application/pdf"
    const count = store.prompt.parts.filter((x) => {
      if (x.type !== "file") return false
      if (pdf) return x.mime === "application/pdf"
      return x.mime.startsWith("image/")
    }).length
    const virtualText = pdf ? `[PDF ${count + 1}]` : `[Image ${count + 1}]`
    const extmarkEnd = extmarkStart + virtualText.length
    const textToInsert = virtualText + " "

    input.insertText(textToInsert)

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId,
    })

    const part: Omit<FilePart, "id" | "messageID" | "sessionID"> = {
      type: "file" as const,
      mime: file.mime,
      filename: file.filename,
      url: `data:${file.mime};base64,${file.content}`,
      source: {
        type: "file",
        path: file.filepath ?? file.filename ?? "",
        text: {
          start: extmarkStart,
          end: extmarkEnd,
          value: virtualText,
        },
      },
    }
    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push(part)
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
    return
  }

  async function attachPath(filepath: string) {
    const filename = path.basename(filepath)
    const mime = await Filesystem.mimeType(filepath).catch(() => undefined)
    const kind = classifyAttachment(mime)

    if (kind === "svg") {
      const content = await Filesystem.readText(filepath).catch(() => undefined)
      if (content) {
        pasteText(content, `[SVG: ${filename}]`)
        return
      }
    }

    if (kind === "media" && mime) {
      const size = await Filesystem.size(filepath).catch(() => 0)
      if (size > ATTACH_MAX_BYTES) {
        toast.show({
          variant: "error",
          message: `${filename} is ${formatBytes(size)} — media attachments must be under ${formatBytes(ATTACH_MAX_BYTES)}`,
        })
        return
      }
      const content = await Filesystem.readArrayBuffer(filepath)
        .then((buffer) => Buffer.from(buffer).toString("base64"))
        .catch(() => undefined)
      if (content) {
        await pasteAttachment({ filename, filepath, mime, content })
        return
      }
    }

    const text = await Filesystem.readText(filepath).catch(() => undefined)
    if (text === undefined) return
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    if (
      isLargeText(normalized.trim()) &&
      kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary)
    ) {
      pasteText(normalized, `[File: ${filename}]`)
      return
    }
    input.insertText(normalized)
    setTimeout(() => {
      if (!input || input.isDestroyed) return
      input.getLayoutNode().markDirty()
      renderer.requestRender()
    }, 0)
  }

  function clearPrompt() {
    if (store.prompt.input.trim().length >= DRAFT_RETENTION_MIN_CHARS || store.prompt.parts.length > 0) {
      history.append({
        ...store.prompt,
        mode: store.mode,
      })
    }
    input.clear()
    input.extmarks.clear()
    setStore("prompt", {
      input: "",
      parts: [],
    })
    setStore("extmarkToPartIndex", new Map())
  }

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

  return (
    <>
      <box ref={(r: BoxRenderable) => (anchor = r)} visible={props.visible !== false} width="100%" minWidth={0}>
        <box
          border={["left"]}
          borderColor="#ff6800"
          customBorderChars={{
            ...SplitBorder.customBorderChars,
            bottomLeft: "╹",
          }}
          width="100%"
          minWidth={0}
        >
          <box
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            flexShrink={0}
            backgroundColor={theme.backgroundElement}
            flexGrow={1}
            width="100%"
            minWidth={0}
          >
            <textarea
              placeholder={placeholderText()}
              placeholderColor={theme.textMuted}
              textColor={leader() ? theme.textMuted : theme.text}
              focusedTextColor={leader() ? theme.textMuted : theme.text}
              minHeight={2}
              maxHeight={12}
              onContentChange={() => {
                const value = input.plainText
                setStore("prompt", "input", value)
                auto()?.onInput(value)
                syncExtmarksWithPromptParts()
                setCursorVersion((value) => value + 1)
              }}
onCursorChange={() => {
                setCursorVersion((value) => value + 1)
                if (store.mode === "normal") auto()?.onCursorChange()
              }}
              onKeyDown={(e: { preventDefault(): void }) => {
                if (props.disabled) {
                  e.preventDefault()
                  return
                }
              }}
              onSubmit={() => {
                // IME: double-defer so the last composed character (e.g. Korean
                // hangul) is flushed to plainText before we read it for submission.
                setTimeout(() => setTimeout(() => submit(), 0), 0)
              }}
              onPaste={async (event: PasteEvent) => {
                if (props.disabled) {
                  promptLog.info("prompt paste dropped: prompt disabled", { bytes: event.bytes.length })
                  event.preventDefault()
                  return
                }

                // Normalize line endings at the boundary
                // Windows ConPTY/Terminal often sends CR-only newlines in bracketed paste
                // Replace CRLF first, then any remaining CR
                const normalizedText = decodePasteBytes(event.bytes).replace(/\r\n/g, "\n").replace(/\r/g, "\n")
                const pastedContent = normalizedText.trim()
                // Size and shape only: the clipboard may hold secrets, and the
                // log is copied into bug reports.
                promptLog.info("prompt paste received", {
                  bytes: event.bytes.length,
                  lines: (normalizedText.match(/\n/g)?.length ?? 0) + 1,
                  empty: pastedContent.length === 0,
                })

                // Windows Terminal <1.25 can surface image-only clipboard as an
                // empty bracketed paste. Windows Terminal 1.25+ does not.
                if (!pastedContent) {
                  keymap.dispatchCommand("prompt.paste")
                  return
                }

                // Once we cross an async boundary below, the terminal may perform its
                // default paste unless we suppress it first and handle insertion ourselves.
                event.preventDefault()

                await pasteInputText(normalizedText)
              }}
              ref={(r: TextareaRenderable) => {
                input = r
                setInputTarget(r)
                if (promptPartTypeId === 0) {
                  promptPartTypeId = input.extmarks.registerType("prompt-part")
                }
                props.ref?.(ref)
                setTimeout(() => {
                  // setTimeout is a workaround and needs to be addressed properly
                  if (!input || input.isDestroyed) return
                  input.cursorColor = theme.text
                }, 0)
              }}
              onMouseDown={(r: MouseEvent) => r.target?.focus()}
              focusedBackgroundColor={theme.backgroundElement}
              cursorColor={props.disabled ? theme.backgroundElement : theme.text}
              syntaxStyle={syntax()}
            />
            <box flexDirection="row" flexShrink={0} paddingTop={1} gap={1} justifyContent="space-between">
              <box flexDirection="row" gap={1}>
                <Show when={displayAgent()} fallback={<box height={1} />}>
                  {(agent) => (
                    <>
                      <text
                        fg={fadeColor(highlight(), agentMetaAlpha())}
                        onMouseUp={(e: any) => { e?.preventDefault?.(); dialog.replace(() => <DialogAgent />) }}
                      >
                        {store.mode === "shell"
                          ? t("status.shell")
                          : (agent().displayName ?? Locale.titlecase(agent().name ?? ""))}{" "}
                        </text>
                      <Show when={store.mode === "normal"}>
                        <box flexDirection="row" gap={1}>
                          <text fg={fadeColor(theme.textMuted, modelMetaAlpha())}>·</text>
                          <text
                            flexShrink={0}
                            fg={fadeColor(leader() ? theme.textMuted : theme.text, modelMetaAlpha())}
                            onMouseUp={(e: any) => { e?.preventDefault?.(); dialog.replace(() => <DialogModel />) }}
                          >
                            {local.model.parsed().model}
                          </text>
                          <text fg={fadeColor(theme.textMuted, modelMetaAlpha())}>{currentProviderLabel()}</text>
                          {/* ⚙ agents button removed — model selection is done via model name */}
                          <Show when={showVariant()}>
                            <text fg={fadeColor(theme.textMuted, variantMetaAlpha())}>·</text>
                            <text
                              onMouseUp={(e: any) => { e?.preventDefault?.(); dialog.replace(() => <DialogVariant />) }}
                            >
                              <span style={{ fg: fadeColor(theme.accent, variantMetaAlpha()), bold: true }}>
                                {local.model.variant.current()}
                              </span>
                            </text>
                          </Show>
                        </box>
                      </Show>
                    </>
                  )}
                </Show>
              </box>
              <Show when={hasRightContent()}>
                <box flexDirection="row" gap={1} alignItems="center">
                  {props.right}
                </box>
              </Show>
            </box>
          </box>
        </box>
        <box
          height={1}
flexShrink={0}
          width="100%"
          minWidth={0}
          border={["left"]}
          borderColor="#ff6800"
          customBorderChars={{
            ...EmptyBorder,
            vertical: theme.backgroundElement.a !== 0 ? "╹" : " ",
          }}
        >
          <box
            height={1}
            border={["bottom"]}
            borderColor={theme.backgroundElement}
            customBorderChars={
              theme.backgroundElement.a !== 0
                ? {
                    ...EmptyBorder,
                    horizontal: "▀",
                  }
                : {
                    ...EmptyBorder,
                    horizontal: " ",
                  }
            }
          />
        </box>
        {/* Token row: run status on the left, statistics and control hints on
            the right. System messages live in the row below, so this line never
            wraps and never changes height. */}
        <box width="100%" height={1} flexShrink={0} flexDirection="row" minWidth={0}>
          <Show when={working()}>
            <box flexShrink={0} flexDirection="row" gap={1} alignItems="center">
              <Show when={kv.get("animations_enabled", true)} fallback={<text fg={theme.textMuted}>[⋯]</text>}>
                <spinner color={spinnerDef().color} frames={spinnerDef().frames} interval={40} />
              </Show>
              <Show when={runStatus()}>
                {(label) => (
                  <text flexShrink={0} fg={theme.textMuted}>
                    {label()}
                  </text>
                )}
              </Show>
              <text
                flexShrink={0}
                fg={store.interrupt > 0 ? theme.primary : theme.text}
                onMouseUp={() => {
                  // One implementation of the double-press state and the
                  // bounded abort: the same command the keymap runs.
                  command.run("session.interrupt")
                }}
              >
                esc{" "}
                <span style={{ fg: store.interrupt > 0 ? theme.primary : theme.textMuted }}>{systemEsc()}</span>
              </text>
            </box>
          </Show>
          <box flexGrow={1} />
          <box gap={2} flexDirection="row" flexShrink={0}>
            <Show when={editorContextLabelState() !== "none" ? editorFileLabelDisplay() : undefined}>
              {(file) => (
                <text fg={editorContextLabelState() === "pending" ? theme.secondary : theme.textMuted}>{file()}</text>
              )}
            </Show>
            <Switch>
              <Match when={store.mode === "normal"}>
                <Switch>
                  <Match when={usage()}>
                    {(item) => (
                      <text fg={theme.textMuted} wrapMode="none">
                        {item().context}
                      </text>
                    )}
                  </Match>
                  <Match when={true}>
                    <text fg={theme.text}>
                      {agentShortcut()} <span style={{ fg: theme.textMuted }}>{t("status.agents")}</span>
                    </text>
                  </Match>
                </Switch>
                <text
                  selectable={false}
                  fg={theme.text}
                  onMouseDown={(e: MouseEvent) => { e.preventDefault?.(); command.show() }}
                >
                  {paletteShortcut()} <span style={{ fg: theme.textMuted }}>{t("dialog.commandsHint")}</span>
                </text>
              </Match>
              <Match when={store.mode === "shell"}>
                <text fg={theme.text}>
                  esc <span style={{ fg: theme.textMuted }}>{t("session.exitShellMode")}</span>
                </text>
              </Match>
            </Switch>
          </box>
        </box>
        {/* Permanent system row: the LAST line of the prompt chrome, directly
            under the prompt area (input, model line, token row). It holds stall
            and retry messages, workspace/warp notices and hints; the run status
            (spinner, «Думаю…»/«Работа…», ESC) lives on the token row above.
            In a session it always exists, idle or busy, so a message appearing
            or disappearing cannot grow the footer or move the bottom edge. On
            the home prompt (no session) there is no run status to show; the row
            appears only while a workspace is being created, instead of leaving
            a stray empty label under the input.
            The message cell takes the remaining width, truncates with «…» and
            never wraps, so the row is always exactly one line tall. */}
        <Show when={props.sessionID !== undefined || workspaceCreating()}>
        <box
          ref={(r: BoxRenderable) => {
            systemRow = r
            setSystemRowWidth(r.width)
          }}
          onSizeChange={() => {
            if (systemRow) setSystemRowWidth(systemRow.width)
          }}
          height={1}
          flexShrink={0}
          width="100%"
          minWidth={0}
          flexDirection="row"
          gap={1}
          paddingLeft={1}
        >
          <text flexShrink={0} fg={theme.textMuted}>
            {systemLabel()}
          </text>
          <box flexGrow={1} minWidth={0} height={1} flexDirection="row" gap={1}>
            <Switch>
              <Match when={status().type === "retry"}>
                {(() => {
                  const retry = createMemo(() => {
                    const s = status()
                    if (s.type !== "retry") return
                    return s
                  })
                  const message = createMemo(() => {
                    const r = retry()
                    if (!r) return
                    if (r.message.includes("exceeded your current quota") && r.message.includes("gemini"))
                      return t("status.geminiBusy")
                    if (r.message.length > 80) return Locale.truncate(r.message, 80)
                    return r.message
                  })
                  const isTruncated = createMemo(() => {
                    const r = retry()
                    if (!r) return false
                    return r.message.length > 120
                  })
                  const [seconds, setSeconds] = createSignal(0)
                  onMount(() => {
                    const timer = setInterval(() => {
                      const next = retry()?.next
                      if (next) setSeconds(Math.round((next - Date.now()) / 1000))
                    }, 1000)

                    onCleanup(() => {
                      clearInterval(timer)
                    })
                  })
                  const handleMessageClick = () => {
                    const r = retry()
                    if (!r) return
                    if (isTruncated()) {
                      void DialogAlert.show(dialog, t("status.retryErrorTitle"), r.message)
                    }
                  }

                  const retryText = () => {
                    const r = retry()
                    if (!r) return ""
                    const baseMessage = message()
                    const truncatedHint = isTruncated() ? t("status.retryClickExpand") : ""
                    const duration = formatDuration(seconds())
                    const retryInfo = ` [${duration ? t("status.retryIn", { duration }) : ""}${t("status.retryAttempt", { attempt: r.attempt })}]`
                    return baseMessage + truncatedHint + retryInfo
                  }

                  return (
                    <Show when={retry()}>
                      <box flexGrow={1} flexShrink={1} minWidth={0} onMouseUp={handleMessageClick}>
                        <text width="100%" fg={theme.error} wrapMode="none">
                          {Locale.truncate(retryText(), systemTextWidth())}
                        </text>
                      </box>
                    </Show>
                  )
                })()}
              </Match>
              {/* nocowboy_change start — provider stall countdown: silent
                  streams used to look like a frozen spinner, so the
                  watchdog abort felt random */}
              <Match when={hasStall()}>
                {(() => {
                  const stall = createMemo(() => {
                    const s = status()
                    if (s.type !== "busy") return
                    return s.stall
                  })
                  const [remaining, setRemaining] = createSignal(0)
                  const updateRemaining = () => {
                    const st = stall()
                    if (!st) return
                    setRemaining(Math.max(0, Math.round((st.stalled_at + st.budget_ms - Date.now()) / 1000)))
                  }
                  onMount(() => {
                    updateRemaining()
                    const timer = setInterval(updateRemaining, 1000)
                    onCleanup(() => clearInterval(timer))
                  })
                  const stallText = () => {
                    const st = stall()
                    if (!st) return ""
                    // The server sends an English `message`; the phase is
                    // stable data, so the TUI localizes from it instead of
                    // showing raw server text in a Russian UI.
                    const message = t(
                      st.phase === "first-event" ? "status.stallFirstEvent" : "status.stallBetweenEvents",
                    )
                    return `${message} — ${t("status.stallAborting", { seconds: remaining() })}`
                  }
                  return (
                    <Show when={stall()}>
                      <box flexGrow={1} flexShrink={1} minWidth={0}>
                        <text width="100%" fg={theme.warning} wrapMode="none">
                          {Locale.truncate(stallText(), systemTextWidth())}
                        </text>
                      </box>
                    </Show>
                  )
                })()}
              </Match>
              {/* nocowboy_change end */}
              <Match when={store.exitPress > 0}>
                <text flexShrink={1} minWidth={0} fg={theme.primary} wrapMode="none">
                  {Locale.truncate(`ctrl+c ${t("status.againToExit")}`, systemTextWidth())}
                </text>
              </Match>
              <Match when={warpNotice()}>
                {(notice) => (
                  <text flexShrink={1} minWidth={0} fg={theme.accent} wrapMode="none">
                    {Locale.truncate(notice(), systemTextWidth())}
                  </text>
                )}
              </Match>
              <Match when={props.hint}>
                <box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="row">
                  {props.hint}
                </box>
              </Match>
              <Match when={workspaceLabel()}>
                {(workspace) => (
                  <box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="row" gap={1}>
                    <Show when={workspaceCreating()}>
                      <Spinner color={theme.accent} />
                    </Show>
                    <text
                      flexShrink={1}
                      minWidth={0}
                      fg={workspaceCreating() ? theme.accent : theme.text}
                      wrapMode="none"
                    >
                      {Locale.truncate(
                        (() => {
                          const item = workspace()
                          if (item.type === "new") {
                            if (workspaceCreating())
                              return t("status.workspaceCreating", { type: item.workspaceType }) + ".".repeat(workspaceCreatingDots())
                            return `${t("status.workspace")} ${t("status.workspaceNew", { type: item.workspaceType })}`
                          }
                          return `${t("status.workspace")} ${item.workspaceName}`
                        })(),
                        systemTextWidth(),
                      )}
                    </text>
                  </box>
                )}
              </Match>
            </Switch>
          </box>
        </box>
        </Show>
      </box>
      <Autocomplete
        sessionID={props.sessionID}
        ref={(r) => {
          setAuto(() => r)
        }}
        anchor={() => anchor}
        input={() => input}
        setPrompt={(cb) => {
          setStore("prompt", produce(cb))
        }}
        setExtmark={(partIndex, extmarkId) => {
          setStore("extmarkToPartIndex", (map: Map<number, number>) => {
            const newMap = new Map(map)
            newMap.set(extmarkId, partIndex)
            return newMap
          })
        }}
        value={store.prompt.input}
        fileStyleId={fileStyleId}
        agentStyleId={agentStyleId}
        promptPartTypeId={() => promptPartTypeId}
      />
    </>
  )
}
