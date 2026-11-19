/**
 * Prompt keybindings: stash commands, paste/clear, ctrl+c exit, shell-mode and
 * history navigation.
 *
 * Moved verbatim from `prompt/index.tsx`; the component passes its state in and
 * keeps only the call.
 */

import { createMemo } from "solid-js"
import type { CommandContext } from "@opentui/keymap"
import type { KeyEvent, Renderable, TextareaRenderable } from "@opentui/core"
import { useBindings } from "@tui/keymap"
import { useTuiConfig } from "@tui/context/tui-config"
import { DialogStash } from "@/nocowboy/cli/cmd/tui/component/dialog-stash"
import { randomIndex } from "@/nocowboy/cli/cmd/tui/component/prompt/format"
import type { PromptStoreState } from "@/nocowboy/cli/cmd/tui/component/prompt/store"
import type { PromptProps } from "@/nocowboy/cli/cmd/tui/component/prompt/props"
import type { usePromptHistory } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import type { usePromptStash } from "@/nocowboy/cli/cmd/tui/component/prompt/stash"
import type { useDialog } from "@tui/ui/dialog"
import type { SetStoreFunction } from "solid-js/store"
import type { PromptInfo } from "@tui/context/prompt"

export type PromptBindingsContext = {
  props: PromptProps
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  input: () => TextareaRenderable
  inputTarget: () => Renderable | undefined
  autoVisible: () => unknown
  cursorVersion: () => number
  shell: () => string[]
  exit: () => void | Promise<void>
  tuiConfig: ReturnType<typeof useTuiConfig>
  dialog: ReturnType<typeof useDialog>
  stash: ReturnType<typeof usePromptStash>
  history: ReturnType<typeof usePromptHistory>
  restoreExtmarksFromParts: (parts: PromptInfo["parts"]) => void
}

export function createPromptBindings(ctx: PromptBindingsContext) {
  const { props, store, setStore, inputTarget, dialog, stash, history, exit, cursorVersion, autoVisible, shell } = ctx
  const tuiConfig = ctx.tuiConfig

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
          ctx.input().extmarks.clear()
          ctx.input().clear()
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
            ctx.input().setText(entry.input)
            setStore("prompt", { input: entry.input, parts: entry.parts })
            ctx.restoreExtmarksFromParts(entry.parts)
            ctx.input().gotoBufferEnd()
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
                ctx.input().setText(entry.input)
                setStore("prompt", { input: entry.input, parts: entry.parts })
                ctx.restoreExtmarksFromParts(entry.parts)
                ctx.input().gotoBufferEnd()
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
      bindings: ctx.tuiConfig.keybinds.get("prompt.paste"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !props.disabled && store.prompt.input !== "",
      bindings: ctx.tuiConfig.keybinds.get("prompt.clear"),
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
}
