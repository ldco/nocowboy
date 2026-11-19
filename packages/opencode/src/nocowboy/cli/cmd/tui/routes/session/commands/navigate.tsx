/**
 * Message navigation: first and last message, the last user message, then the
 * next or previous visible message.
 */

import type { ScrollBoxRenderable } from "@opentui/core"
import type { SessionRoute } from "@tui/context/route"
import type { useDialog } from "@tui/ui/dialog"
import type { useSync } from "@tui/context/sync"
import type { Message, Session } from "@nocowboy/sdk/v2"
import type { SessionCommand } from "./types"

export type NavigateCommandsInput = {
  route: SessionRoute
  session: () => Session | undefined
  messages: () => Message[]
  sync: ReturnType<typeof useSync>
  dialog: ReturnType<typeof useDialog>
  scroll: () => ScrollBoxRenderable
  scrollToMessage: (direction: "next" | "prev", dialog: ReturnType<typeof useDialog>) => void
}

export function navigateCommands(input: NavigateCommandsInput): SessionCommand[] {
  return [
    {
      title: "First message",
      value: "session.first",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollTo(0)
        input.dialog.clear()
      },
    },

    {
      title: "Last message",
      value: "session.last",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollTo(input.scroll().scrollHeight)
        input.dialog.clear()
      },
    },

    {
      title: "Jump to last user message",
      value: "session.messages_last_user",
      category: "Session",
      hidden: true,
      run: () => {
        const messages = input.sync.data.message[input.route.sessionID]
        if (!messages || !messages.length) return

        // Find the most recent user message with non-ignored, non-synthetic text parts
        for (let i = messages.length - 1; i >= 0; i--) {
          const message = messages[i]
          if (!message || message.role !== "user") continue

          const parts = input.sync.data.part[message.id]
          if (!parts || !Array.isArray(parts)) continue

          const hasValidTextPart = parts.some(
            (part) => part && part.type === "text" && !part.synthetic && !part.ignored,
          )

          if (hasValidTextPart) {
            const child = input
              .scroll()
              .getChildren()
              .find((child) => {
                return child.id === message.id
              })
            if (child) input.scroll().scrollBy(child.y - input.scroll().y - 1)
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
      run: () => input.scrollToMessage("next", input.dialog),
    },

    {
      title: "Previous message",
      value: "session.message.previous",
      category: "Session",
      hidden: true,
      run: () => input.scrollToMessage("prev", input.dialog),
    },
  ]
}
