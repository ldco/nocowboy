/**
 * Session layout commands: rename, jump through the timeline, fork.
 */

import { Clipboard } from "@tui/util/clipboard"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import { t } from "@tui/context/i18n"
import { DialogSessionRename } from "@/nocowboy/cli/cmd/tui/component/dialog-session-rename"
import { DialogTimeline } from "@/nocowboy/cli/cmd/tui/routes/session/dialog-timeline"
import { DialogForkFromTimeline } from "@/nocowboy/cli/cmd/tui/routes/session/dialog-fork-from-timeline"
import type { useLocal } from "@tui/context/local"
import type { useDialog } from "@tui/ui/dialog"
import type { useKV } from "@tui/context/kv"
import type { useSDK } from "@tui/context/sdk"
import type { useSync } from "@tui/context/sync"
import type { useToast } from "@tui/ui/toast"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { SessionRoute } from "@tui/context/route"
import type { PromptRef } from "@/nocowboy/cli/cmd/tui/component/prompt"
import type { Session } from "@nocowboy/sdk/v2"
import type { SessionCommand } from "./types"

import type { SessionOpsInput } from "./session"

export function sessionInfoCommands(input: SessionOpsInput): SessionCommand[] {
  return [
    {
      title: "Rename session",
      value: "session.rename",
      category: "Session",
      slash: {
        name: "rename",
      },
      run: () => {
        input.dialog.replace(() => <DialogSessionRename session={input.route.sessionID} />)
      },
    },

    {
      title: "Jump to message",
      value: "session.timeline",
      category: "Session",
      slash: {
        name: "timeline",
      },
      run: () => {
        input.dialog.replace(() => (
          <DialogTimeline
            onMove={(messageID) => {
              const child = input
                .scroll()
                .getChildren()
                .find((child) => {
                  return child.id === messageID
                })
              if (child) input.scroll().scrollBy(child.y - input.scroll().y - 1)
            }}
            sessionID={input.route.sessionID}
            setPrompt={(promptInfo) => input.prompt()?.set(promptInfo)}
          />
        ))
      },
    },

    {
      title: "Fork session",
      value: "session.fork",
      category: "Session",
      slash: {
        name: "fork",
      },
      run: () => {
        input.dialog.replace(() => (
          <DialogForkFromTimeline
            onMove={(messageID) => {
              if (!messageID) return
              const child = input
                .scroll()
                .getChildren()
                .find((child) => {
                  return child.id === messageID
                })
              if (child) input.scroll().scrollBy(child.y - input.scroll().y - 1)
            }}
            sessionID={input.route.sessionID}
          />
        ))
      },
    },
  ]
}
