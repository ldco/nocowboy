/**
 * The "open editor" palette entry: it expands the draft into `$EDITOR` and
 * re-anchors the non-text parts to their new offsets, dropping the parts whose
 * virtual text the human deleted.
 */

import type { KeyEvent, Renderable } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import * as Editor from "@tui/util/editor"
import type { PromptCommandEntry, PromptCommands } from "./commands"

export function promptEditorCommand(ctx: PromptCommands): PromptCommandEntry {
  const { dialog, store, setStore, input, renderer, restoreExtmarksFromParts } = ctx
  return {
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

      input()?.setText(content)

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
      const target = input()
      if (target) target.cursorOffset = Bun.stringWidth(content)
    },
  }
}
