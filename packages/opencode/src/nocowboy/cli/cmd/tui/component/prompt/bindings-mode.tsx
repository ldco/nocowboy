/**
 * Prompt mode bindings: shell-mode entry/exit and history navigation.
 *
 * Split from `bindings.tsx` to stay inside the file-length limit; the wiring is
 * the same context object.
 */

import type { TextareaRenderable } from "@opentui/core"
import { useBindings } from "@tui/keymap"
import { randomIndex } from "@/nocowboy/cli/cmd/tui/component/prompt/format"
import type { PromptStoreState } from "@/nocowboy/cli/cmd/tui/component/prompt/store"
import type { PromptProps } from "@/nocowboy/cli/cmd/tui/component/prompt/props"
import type { usePromptHistory } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import type { useTuiConfig } from "@tui/context/tui-config"
import type { SetStoreFunction } from "solid-js/store"
import type { PromptInfo } from "@tui/context/prompt"
import type { Renderable } from "@opentui/core"

export type PromptModeBindingsContext = {
  props: PromptProps
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  input: () => TextareaRenderable
  inputTarget: () => Renderable | undefined
  autoVisible: () => unknown
  cursorVersion: () => number
  shell: () => string[]
  history: ReturnType<typeof usePromptHistory>
  restoreExtmarksFromParts: (parts: PromptInfo["parts"]) => void
  tuiConfig: ReturnType<typeof useTuiConfig>
}

export function createPromptModeBindings(ctx: PromptModeBindingsContext) {
  const { props, store, setStore, inputTarget, history, cursorVersion, autoVisible, shell } = ctx
  const tuiConfig = ctx.tuiConfig

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return (
          inputTarget() !== undefined &&
          !props.disabled &&
          store.mode === "normal" &&
          !ctx.autoVisible() &&
          ctx.input()?.visualCursor.offset === 0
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
        return inputTarget() !== undefined && store.mode === "shell" && ctx.input()?.visualCursor.offset === 0
      })(),
      bindings: [{ key: "backspace", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !props.disabled && !ctx.autoVisible() && ctx.input() !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.previous",
          title: "Previous prompt history",
          category: "Prompt",
          run() {
            if (ctx.input().cursorOffset !== 0) {
              if (ctx.input().scrollY + ctx.input().visualCursor.visualRow === 0) ctx.input().cursorOffset = 0
              return false
            }

            const item = history.move(-1, ctx.input().plainText)
            if (!item) return false
            ctx.input().setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            ctx.restoreExtmarksFromParts(item.parts)
            ctx.input().cursorOffset = 0
          },
        },
      ],
      bindings: ctx.tuiConfig.keybinds.get("prompt.history.previous"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !props.disabled && !ctx.autoVisible() && ctx.input() !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.next",
          title: "Next prompt history",
          category: "Prompt",
          run() {
            if (ctx.input().cursorOffset !== ctx.input().plainText.length) {
              if (
                ctx.input().scrollY + ctx.input().visualCursor.visualRow ===
                Math.max(0, ctx.input().editorView.getTotalVirtualLineCount() - 1)
              )
                ctx.input().cursorOffset = ctx.input().plainText.length
              return false
            }

            const item = history.move(1, ctx.input().plainText)
            if (!item) return false
            ctx.input().setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            ctx.restoreExtmarksFromParts(item.parts)
            ctx.input().cursorOffset = ctx.input().plainText.length
          },
        },
      ],
      bindings: ctx.tuiConfig.keybinds.get("prompt.history.next"),
    }
  })
}
