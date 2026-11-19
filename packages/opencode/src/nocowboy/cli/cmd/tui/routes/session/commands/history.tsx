/**
 * Revert and coarse scrolling: undo/redo through the revert API, then the page,
 * half-page and line bindings.
 */

import { t } from "@tui/context/i18n"
import type { PromptInfo } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { SessionRoute } from "@tui/context/route"
import type { useDialog } from "@tui/ui/dialog"
import type { useSDK } from "@tui/context/sdk"
import type { useSync } from "@tui/context/sync"
import type { Message, Session } from "@nocowboy/sdk/v2"
import type { PromptRef } from "@/nocowboy/cli/cmd/tui/component/prompt"
import type { SessionCommand } from "./types"

export type HistoryCommandsInput = {
  route: SessionRoute
  session: () => Session | undefined
  messages: () => Message[]
  sync: ReturnType<typeof useSync>
  sdk: ReturnType<typeof useSDK>
  dialog: ReturnType<typeof useDialog>
  scroll: () => ScrollBoxRenderable
  prompt: () => PromptRef | undefined
  toBottom: () => void
}

export function revertCommands(input: HistoryCommandsInput): SessionCommand[] {
  return [
    {
      title: "Undo previous message",
      value: "session.undo",
      category: "Session",
      slash: {
        name: "undo",
      },
      run: async () => {
        const status = input.sync.data.session_status?.[input.route.sessionID]
        if (status?.type !== "idle")
          await input.sdk.client.session.abort({ sessionID: input.route.sessionID }).catch(() => {})
        const revert = input.session()?.revert?.messageID
        const message = input.messages().findLast((x) => (!revert || x.id < revert) && x.role === "user")
        if (!message) return
        void input.sdk.client.session
          .revert({
            sessionID: input.route.sessionID,
            messageID: message.id,
          })
          .then(() => {
            input.toBottom()
          })
        const parts = input.sync.data.part[message.id]
        input.prompt()?.set(
          parts.reduce(
            (agg, part) => {
              if (part.type === "text") {
                if (!part.synthetic) agg.input += part.text
              }
              if (part.type === "file") agg.parts.push(part)
              return agg
            },
            { input: "", parts: [] as PromptInfo["parts"] },
          ),
        )
        input.dialog.clear()
      },
    },

    {
      title: "Redo",
      value: "session.redo",
      category: "Session",
      enabled: !!input.session()?.revert?.messageID,
      slash: {
        name: "redo",
      },
      run: () => {
        input.dialog.clear()
        const messageID = input.session()?.revert?.messageID
        if (!messageID) return
        const message = input.messages().find((x) => x.role === "user" && x.id > messageID)
        if (!message) {
          void input.sdk.client.session.unrevert({
            sessionID: input.route.sessionID,
          })
          input.prompt()?.set({ input: "", parts: [] })
          return
        }
        void input.sdk.client.session.revert({
          sessionID: input.route.sessionID,
          messageID: message.id,
        })
      },
    },
  ]
}

export type ScrollCommandsInput = Omit<HistoryCommandsInput, "messages" | "toBottom">

export function scrollCommands(input: ScrollCommandsInput): SessionCommand[] {
  return [
    {
      title: "Page up",
      value: "session.page.up",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollBy(-input.scroll().height / 2)
        input.dialog.clear()
      },
    },

    {
      title: "Page down",
      value: "session.page.down",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollBy(input.scroll().height / 2)
        input.dialog.clear()
      },
    },

    {
      title: "Line up",
      value: "session.line.up",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollBy(-1)
        input.dialog.clear()
      },
    },

    {
      title: "Line down",
      value: "session.line.down",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollBy(1)
        input.dialog.clear()
      },
    },

    {
      title: "Half page up",
      value: "session.half.page.up",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollBy(-input.scroll().height / 4)
        input.dialog.clear()
      },
    },

    {
      title: "Half page down",
      value: "session.half.page.down",
      category: "Session",
      hidden: true,
      run: () => {
        input.scroll().scrollBy(input.scroll().height / 4)
        input.dialog.clear()
      },
    },
  ]
}
