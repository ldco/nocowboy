/**
 * The prompt's command palette entries, split by what they act on.
 *
 * Each entry is a small factory so `Prompt` composes them in the original
 * registration order and the palette grouping does not change. `input` is an
 * accessor: the textarea is assigned by a ref callback after the command list
 * is created.
 */

import type { CommandContext } from "@opentui/keymap"
import type { KeyEvent, Renderable, TextareaRenderable } from "@opentui/core"
import type { SetStoreFunction } from "solid-js/store"
import type { PromptInfo } from "@tui/context/prompt"
import type { PromptStoreState } from "./store"
import type { PromptProps } from "./props"
import type { WorkspaceSelection } from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-create"
import type { AutocompleteRef } from "./autocomplete"
import * as Clipboard from "@tui/util/clipboard"
import { DialogFilePicker } from "@/nocowboy/components/dialog-file-picker"
import { DialogSkill } from "@/nocowboy/cli/cmd/tui/component/dialog-skill"
import type { createPromptAttach } from "./attach"
import type { createPromptPaste } from "./paste"

type Dialog = ReturnType<typeof import("@tui/ui/dialog").useDialog>
type Sync = ReturnType<typeof import("@tui/context/sync").useSync>
type Project = ReturnType<typeof import("@tui/context/project").useProject>
type SDK = ReturnType<typeof import("@tui/context/sdk").useSDK>
type Toast = ReturnType<typeof import("@tui/ui/toast").useToast>
type Translate = typeof import("@tui/context/i18n").t
type Attach = ReturnType<typeof createPromptAttach>
type Paste = ReturnType<typeof createPromptPaste>

export type PromptCommands = {
  props: PromptProps
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  dialog: Dialog
  toast: Toast
  sdk: SDK
  sync: Sync
  project: Project
  input: () => TextareaRenderable | undefined
  attach: Attach
  paste: Paste
  auto: () => AutocompleteRef | undefined
  renderer: ReturnType<typeof import("@opentui/solid").useRenderer>
  clearPrompt: () => void
  submit: () => Promise<boolean>
  editorContext: () => unknown
  dismissEditorContext: () => void
  restoreExtmarksFromParts: (parts: PromptInfo["parts"]) => void
  warpSession: (selection: WorkspaceSelection) => Promise<void>
  t: Translate
}

export type PromptCommandEntry = {
  title: string
  name: string
  category: string
  desc?: string
  hidden?: boolean
  enabled?: boolean
  slashName?: string
  run: (ctx: CommandContext<Renderable, KeyEvent>) => unknown
}

/**
 * Commands that act on the draft text: clear, submit, editor context, paste and
 * attach. Returned in palette order.
 */
export function promptTextCommands(ctx: PromptCommands): PromptCommandEntry[] {
  const {
    dialog,
    store,
    setStore,
    props,
    auto,
    input,
    attach,
    paste,
    clearPrompt,
    submit,
    editorContext,
    dismissEditorContext,
  } = ctx
  return [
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
        if (!input()?.focused) return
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
          await attach.pasteAttachment({
            filename: "clipboard",
            mime: content.mime,
            content: content.data,
          })
          return
        }
        if (content?.mime === "text/plain") {
          await paste.pasteInputText(content.data)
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
              void attach.attachPath(filepath)
            }}
          />
        ))
      },
    },
  ]
}

/** The skills picker, registered right after the editor command. */
export function promptSkillsCommand(ctx: PromptCommands): PromptCommandEntry {
  const { dialog, setStore, input } = ctx
  return {
    title: "Skills",
    name: "prompt.skills",
    category: "Prompt",
    slashName: "skills",
    run: () => {
      dialog.replace(() => (
        <DialogSkill
          onSelect={(skill) => {
            input()?.setText(`/${skill} `)
            setStore("prompt", {
              input: `/${skill} `,
              parts: [],
            })
            input()?.gotoBufferEnd()
          }}
        />
      ))
    },
  }
}
