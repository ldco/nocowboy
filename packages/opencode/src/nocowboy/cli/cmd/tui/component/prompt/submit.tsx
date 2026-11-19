/**
 * Prompt submission: validation, media-capability checks, the send itself and
 * the restore-on-failure path.
 *
 * Moved verbatim from `prompt/index.tsx`. Every dependency is passed in through
 * `ctx`, so the component keeps only the wiring and the render tree.
 */

import { MessageID, PartID } from "@/session/schema"
import { unwrap } from "solid-js/store"
import type { TextareaRenderable } from "@opentui/core"
import { t } from "@tui/context/i18n"
import { formatEditorContext } from "@/nocowboy/cli/cmd/tui/component/prompt/format"
import { assign, sendFailureMessage } from "@/nocowboy/cli/cmd/tui/component/prompt/part"
import { iife } from "@/util/iife"
import { slashMatches } from "@/nocowboy/cli/cmd/command-display"
import { DialogWorkspaceUnavailable } from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-unavailable"
import { openWorkspaceSelect, type WorkspaceSelection } from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-create"
import type * as Log from "@nocowboy/core/util/log"
import type { useLocal } from "@tui/context/local"
import type { useProject } from "@tui/context/project"
import type { useSync } from "@tui/context/sync"
import type { useSDK } from "@tui/context/sdk"
import type { useRoute } from "@tui/context/route"
import type { EditorSelection, useEditorContext } from "@tui/context/editor"
import type { useDialog } from "@tui/ui/dialog"
import type { useToast } from "@tui/ui/toast"
import type { PromptProps } from "@/nocowboy/cli/cmd/tui/component/prompt/props"
import type { PromptStoreState } from "@/nocowboy/cli/cmd/tui/component/prompt/store"
import type { usePromptHistory } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import type { SetStoreFunction } from "solid-js/store"
import type { PromptInfo } from "@tui/context/prompt"

export type PromptSubmitContext = {
  props: PromptProps
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  input: () => TextareaRenderable
  promptLog: ReturnType<typeof Log.create>
  dialog: ReturnType<typeof useDialog>
  toast: ReturnType<typeof useToast>
  sync: ReturnType<typeof useSync>
  sdk: ReturnType<typeof useSDK>
  local: ReturnType<typeof useLocal>
  project: ReturnType<typeof useProject>
  route: ReturnType<typeof useRoute>
  editor: ReturnType<typeof useEditorContext>
  history: ReturnType<typeof usePromptHistory>
  syncExtmarksWithPromptParts: () => void
  restoreExtmarksFromParts: (parts: PromptInfo["parts"]) => void
  workspaceCreating: () => boolean
  autoVisible: () => unknown
  workspaceSelection: () => WorkspaceSelection | undefined
  defaultWorkspaceID: () => string | undefined
  setWarpNotice: (value: string | undefined) => void
  warpSession: (selection: WorkspaceSelection) => Promise<void>
  promptModelWarning: () => void
  exit: () => void | Promise<void>
  promptPartTypeId: () => number
  editorContext: () => EditorSelection | undefined
}

export function createPromptSubmit(ctx: PromptSubmitContext) {
  const {
    props,
    store,
    setStore,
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
    workspaceSelection,
    defaultWorkspaceID,
    setWarpNotice,
    warpSession,
    promptModelWarning,
    exit,
  } = ctx
  const promptLog = ctx.promptLog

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
    const input = ctx.input()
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
      autopilot: ctx.autoVisible(),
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
    const allExtmarks = input.extmarks.getAllForTypeId(ctx.promptPartTypeId())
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
    const editorSelection = ctx.editorContext()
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

  return { submit }
}
