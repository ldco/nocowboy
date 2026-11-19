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
import { createPromptPaste } from "@/nocowboy/cli/cmd/tui/component/prompt/paste"
import { createPromptAttach } from "@/nocowboy/cli/cmd/tui/component/prompt/attach"
import { createPromptBindings } from "@/nocowboy/cli/cmd/tui/component/prompt/bindings"
import { createPromptModeBindings } from "@/nocowboy/cli/cmd/tui/component/prompt/bindings-mode"
import { createPromptSubmit } from "@/nocowboy/cli/cmd/tui/component/prompt/submit"
import { createPromptStatus } from "@/nocowboy/cli/cmd/tui/component/prompt/status"
import { createPromptEditorContext } from "@/nocowboy/cli/cmd/tui/component/prompt/editor"
import { createPromptExtmarks } from "@/nocowboy/cli/cmd/tui/component/prompt/extmarks"
import { createPromptDerived } from "@/nocowboy/cli/cmd/tui/component/prompt/derived"
import { createPromptLifecycle, createPromptRef } from "@/nocowboy/cli/cmd/tui/component/prompt/lifecycle"
import { createPromptWorkspace } from "@/nocowboy/cli/cmd/tui/component/prompt/workspace"
import { createPromptUsage } from "@/nocowboy/cli/cmd/tui/component/prompt/usage"
import { createPromptSessionSync } from "@/nocowboy/cli/cmd/tui/component/prompt/session-sync"
import {
  promptSkillsCommand,
  promptTextCommands,
  type PromptCommands,
} from "@/nocowboy/cli/cmd/tui/component/prompt/commands"
import { sessionInterruptCommand, workspaceWarpCommand } from "@/nocowboy/cli/cmd/tui/component/prompt/commands-session"
import { promptEditorCommand } from "@/nocowboy/cli/cmd/tui/component/prompt/commands-editor"
import type { PromptUi } from "@/nocowboy/cli/cmd/tui/component/prompt/ui"
import { PromptInput } from "@/nocowboy/cli/cmd/tui/component/prompt/view-input"
import { PromptTokenRow } from "@/nocowboy/cli/cmd/tui/component/prompt/view-token-row"
import { PromptSystemRow } from "@/nocowboy/cli/cmd/tui/component/prompt/view-system-row"
import type { PromptProps } from "@/nocowboy/cli/cmd/tui/component/prompt/props"
import {
  ATTACH_MAX_BYTES,
  DRAFT_RETENTION_MIN_CHARS,
  classifyAttachment,
  fadeColor,
  formatBytes,
  formatEditorContext,
  getEditorRangeLabel,
  hasEditorRangeSelection,
  isLargeText,
  randomIndex,
} from "@/nocowboy/cli/cmd/tui/component/prompt/format"
import { computePromptTraits } from "@/nocowboy/cli/cmd/tui/component/prompt/traits"
import { assign, sendFailureMessage } from "@/nocowboy/cli/cmd/tui/component/prompt/part"
import * as Log from "@nocowboy/core/util/log"
import { usePromptStash } from "@/nocowboy/cli/cmd/tui/component/prompt/stash"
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

export type { PromptProps }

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

  const { status, working, runStatus, displayAgent } = createPromptStatus({ props, sync, local, t })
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
  const { editorContext, editorFileLabelDisplay, editorContextLabelState, dismissEditorContext } =
    createPromptEditorContext({ kv, editor, dimensions, Locale })
  const [auto, setAuto] = createSignal<AutocompleteRef>()
  const [cursorVersion, setCursorVersion] = createSignal(0)
  const currentProviderLabel = createMemo(() => local.model.parsed().provider)
  const hasRightContent = createMemo(() => Boolean(props.right))
  const defaultWorkspaceID = createMemo(() => props.workspaceID ?? project.workspace.current())

  const {
    workspaceSelection,
    warpSession,
    workspaceCreating,
    workspaceCreatingDots,
    warpNotice,
    setWarpNotice,
    promptModelWarning,
    setCreatingWorkspace,
  } = createPromptWorkspace({ props, sdk, project, sync, dialog, toast, onOpenWorkspaceSelect: openWorkspaceSelect })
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

  const { lastUserMessage, usage } = createPromptUsage({ props, sync })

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

  createPromptSessionSync({ props, sync, local, args, list, setStore, lastUserMessage })

  const { restoreExtmarksFromParts, syncExtmarksWithPromptParts } = createPromptExtmarks({
    input: () => input,
    setStore,
    fileStyleId,
    agentStyleId,
    pasteStyleId,
    promptPartTypeId: () => promptPartTypeId,
  })

  const ref = createPromptRef({
    input: () => input,
    store,
    setStore,
    restoreExtmarksFromParts,
    submit: () => submit(),
  })

  createPromptLifecycle({
    props,
    store,
    setStore,
    input: () => input,
    auto,
    dialog,
    setInputTarget,
    restoreExtmarksFromParts,
  })
  const exit = useExit()

  createPromptBindings({
    props,
    store,
    setStore,
    input: () => input,
    inputTarget,
    autoVisible: () => auto()?.visible,
    cursorVersion,
    shell,
    exit,
    dialog,
    stash,
    history,
    restoreExtmarksFromParts,
    tuiConfig,
  })
  createPromptModeBindings({
    props,
    store,
    setStore,
    input: () => input,
    inputTarget,
    autoVisible: () => auto()?.visible,
    cursorVersion,
    shell,
    history,
    restoreExtmarksFromParts,
    tuiConfig,
  })

  const attach = createPromptAttach({
    input: () => input,
    parts: () => store.prompt.parts,
    setStore,
    pasteStyleId,
    promptPartTypeId: () => promptPartTypeId,
    toast,
    kv,
    sync,
    renderer,
    pasteText: (text, virtualText) => paste.pasteText(text, virtualText),
  })
  const paste = createPromptPaste({
    input: () => input,
    parts: () => store.prompt.parts,
    setStore,
    pasteStyleId,
    promptPartTypeId: () => promptPartTypeId,
    toast,
    kv,
    sync,
    renderer,
    pasteAttachment: (file) => attach.pasteAttachment(file),
  })
  const { submit } = createPromptSubmit({
    props,
    store,
    setStore,
    input: () => input,
    promptLog,
    dialog,
    toast,
    sync,
    sdk,
    local,
    project,
    route,
    editor,
    history,
    syncExtmarksWithPromptParts,
    restoreExtmarksFromParts,
    workspaceCreating,
    autoVisible: () => auto()?.visible,
    workspaceSelection,
    defaultWorkspaceID,
    setWarpNotice,
    warpSession,
    promptModelWarning,
    exit,
    promptPartTypeId: () => promptPartTypeId,
    editorContext,
  })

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

  // Commands are registered through the keymap, so they must be built after
  // their dependencies: createMemo runs its callback immediately, and every
  // field of the context below (submit, clearPrompt, the extmark sync) is
  // declared above this point on purpose.
  const promptCommands = createMemo(() => {
    const ctx: PromptCommands = {
      props,
      store,
      setStore,
      dialog,
      toast,
      sdk,
      sync,
      project,
      input: () => input,
      attach,
      paste,
      auto,
      renderer,
      clearPrompt,
      submit,
      editorContext,
      dismissEditorContext,
      restoreExtmarksFromParts,
      warpSession,
      t,
    }
    return [
      ...promptTextCommands(ctx),
      sessionInterruptCommand(ctx),
      promptEditorCommand(ctx),
      promptSkillsCommand(ctx),
      workspaceWarpCommand(ctx),
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    }))
  })

  useBindings(() => ({
    commands: promptCommands(),
  }))

  const {
    highlight,
    showVariant,
    agentMetaAlpha,
    modelMetaAlpha,
    variantMetaAlpha,
    placeholderText,
    workspaceLabel,
    spinnerDef,
    systemTextWidth,
    hasStall,
  } = createPromptDerived({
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
    t,
  })
  const ui: PromptUi = {
    props,
    store,
    setStore,
    theme,
    syntax,
    command,
    dialog,
    local,
    kv,
    input: () => input,
    bindInput: (value) => {
      input = value
      setInputTarget(value)
      if (promptPartTypeId === 0) {
        promptPartTypeId = input.extmarks.registerType("prompt-part")
      }
      props.ref?.(ref)
      setTimeout(() => {
        // setTimeout is a workaround and needs to be addressed properly
        if (!input || input.isDestroyed) return
        input.cursorColor = theme.text
      }, 0)
    },
    onContentChange: (value) => {
      setStore("prompt", "input", value)
      auto()?.onInput(value)
      syncExtmarksWithPromptParts()
      setCursorVersion((current) => current + 1)
    },
    onCursorChange: () => {
      setCursorVersion((current) => current + 1)
      if (store.mode === "normal") auto()?.onCursorChange()
    },
    onSubmit: () => {
      // IME: double-defer so the last composed character (e.g. Korean hangul)
      // is flushed to plainText before we read it for submission.
      setTimeout(() => setTimeout(() => submit(), 0), 0)
    },
    handlePaste: async (event) => {
      if (props.disabled) {
        promptLog.info("prompt paste dropped: prompt disabled", { bytes: event.bytes.length })
        event.preventDefault()
        return
      }

      // Normalize line endings at the boundary. Windows ConPTY/Terminal often
      // sends CR-only newlines in bracketed paste: replace CRLF first, then any
      // remaining CR.
      const normalizedText = decodePasteBytes(event.bytes).replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      const pastedContent = normalizedText.trim()
      // Size and shape only: the clipboard may hold secrets, and the log is
      // copied into bug reports.
      promptLog.info("prompt paste received", {
        bytes: event.bytes.length,
        lines: (normalizedText.match(/\n/g)?.length ?? 0) + 1,
        empty: pastedContent.length === 0,
      })

      // Windows Terminal <1.25 can surface image-only clipboard as an empty
      // bracketed paste. Windows Terminal 1.25+ does not.
      if (!pastedContent) {
        keymap.dispatchCommand("prompt.paste")
        return
      }

      // Once we cross an async boundary below, the terminal may perform its
      // default paste unless we suppress it first and handle insertion ourselves.
      event.preventDefault()

      await paste.pasteInputText(normalizedText)
    },
    leader,
    placeholderText,
    displayAgent,
    currentProviderLabel,
    highlight,
    agentMetaAlpha,
    modelMetaAlpha,
    variantMetaAlpha,
    showVariant,
    hasRightContent,
    working,
    spinnerDef,
    runStatus,
    systemEsc,
    editorContextLabelState,
    editorFileLabelDisplay,
    usage,
    agentShortcut,
    paletteShortcut,
    workspaceCreating,
    workspaceCreatingDots,
    workspaceLabel,
    warpNotice,
    systemRow: () => systemRow,
    setSystemRow: (value) => {
      systemRow = value
    },
    setSystemRowWidth,
    systemLabel,
    systemTextWidth,
    status,
    hasStall,
    fadeColor,
    t,
    Locale,
    formatDuration,
  }

  return (
    <>
      <box ref={(r: BoxRenderable) => (anchor = r)} visible={props.visible !== false} width="100%" minWidth={0}>
        <PromptInput ui={ui} />
        <PromptTokenRow ui={ui} />
        <PromptSystemRow ui={ui} />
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
