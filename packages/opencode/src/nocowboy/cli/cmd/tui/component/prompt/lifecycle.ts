/**
 * The prompt's imperative handle and its mount/unmount/focus lifecycle.
 *
 * `stashed` lives here: a draft survives a remount, and the cleanup is the only
 * writer, so the two hooks must share one module-level slot.
 */

import { createEffect, onCleanup, onMount } from "solid-js"
import { unwrap } from "solid-js/store"
import type { SetStoreFunction } from "solid-js/store"
import type { TextareaRenderable } from "@opentui/core"
import type { PromptInfo, PromptRef } from "@tui/context/prompt"
import * as Log from "@nocowboy/core/util/log"
import { computePromptTraits } from "./traits"
import type { PromptStoreState } from "./store"
import type { PromptProps } from "./props"

const promptLog = Log.create({ service: "prompt" })

let stashed: { prompt: PromptInfo; cursor: number } | undefined

type Auto = { visible?: unknown; dismiss: () => void }
type Dialog = ReturnType<typeof import("@tui/ui/dialog").useDialog>

export function createPromptRef(ctx: {
  input: () => TextareaRenderable | undefined
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  restoreExtmarksFromParts: (parts: PromptInfo["parts"]) => void
  submit: () => Promise<boolean> | void
}): PromptRef {
  const { input, store, setStore, restoreExtmarksFromParts, submit } = ctx
  // The ref is only reachable while the textarea is mounted; a destroyed or
  // not-yet-assigned textarea is a no-op instead of a crash.
  return {
    get focused() {
      return input()?.focused ?? false
    },
    get current() {
      return store.prompt
    },
    focus() {
      input()?.focus()
    },
    blur() {
      input()?.blur()
    },
    set(prompt) {
      const el = input()
      if (!el) return
      el.setText(prompt.input)
      setStore("prompt", prompt)
      restoreExtmarksFromParts(prompt.parts)
      el.gotoBufferEnd()
    },
    reset() {
      const el = input()
      el?.clear()
      el?.extmarks.clear()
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
}

export function createPromptLifecycle(ctx: {
  props: PromptProps
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  input: () => TextareaRenderable | undefined
  auto: () => Auto | undefined
  dialog: Dialog
  setInputTarget: (value: TextareaRenderable | undefined) => void
  restoreExtmarksFromParts: (parts: PromptInfo["parts"]) => void
}) {
  const { props, store, setStore, input, auto, dialog, setInputTarget, restoreExtmarksFromParts } = ctx

  onMount(() => {
    const saved = stashed
    stashed = undefined
    if (store.prompt.input) return
    const el = input()
    if (!el || !saved || !saved.prompt.input) return
    el.setText(saved.prompt.input)
    setStore("prompt", saved.prompt)
    restoreExtmarksFromParts(saved.prompt.parts)
    el.cursorOffset = saved.cursor
  })

  onCleanup(() => {
    const el = input()
    if (store.prompt.input && el) {
      stashed = { prompt: unwrap(store.prompt), cursor: el.cursorOffset }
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
    const el = input()
    if (!el || el.isDestroyed) return
    if (props.visible === false || dialog.stack.length > 0) {
      if (el.focused) {
        // A dialog in the stack takes the keyboard: every later keystroke and
        // paste goes to it, not to the prompt. Record it, so a silent "the TUI
        // ignores me" report has a trace instead of 42 minutes of nothing.
        if (dialog.stack.length > 0) promptLog.info("prompt blurred by a dialog", { dialogs: dialog.stack.length })
        el.blur()
      }
      return
    }

    // Slot/plugin updates can remount the background prompt while a dialog is open.
    // Keep focus with the dialog and let the prompt reclaim it after the dialog closes.
    if (!el.focused) {
      promptLog.info("prompt regained focus")
      el.focus()
    }
  })

  createEffect(() => {
    const el = input()
    if (!el || el.isDestroyed) return
    el.traits = {
      ...el.traits,
      ...computePromptTraits({
        mode: store.mode,
        autocompleteVisible: !!auto()?.visible,
      }),
    }
  })
}
