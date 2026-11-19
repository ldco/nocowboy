/**
 * Answer commands: copy the last assistant message and send feedback on it.
 */

import { Clipboard } from "@tui/util/clipboard"
import { t } from "@tui/context/i18n"
import { formatTranscript } from "@tui/util/transcript"
import * as Editor from "@tui/util/editor"
import { Filesystem } from "@/util/filesystem"
import { DialogExportOptions } from "@tui/ui/dialog-export-options"
import { submitFeedback } from "@/nocowboy/cli/cmd/tui/feedback"
import type { Accessor } from "solid-js"
import type { useRenderer } from "@opentui/solid"
import type { SessionRoute } from "@tui/context/route"
import type { useDialog } from "@tui/ui/dialog"
import type { useSDK } from "@tui/context/sdk"
import type { useSync } from "@tui/context/sync"
import type { useToast } from "@tui/ui/toast"
import type { Message, Session } from "@nocowboy/sdk/v2"
import type { SessionCommand } from "./types"

export type MessageCommandsInput = {
  route: SessionRoute
  session: () => Session | undefined
  messages: () => Message[]
  sync: ReturnType<typeof useSync>
  sdk: ReturnType<typeof useSDK>
  dialog: ReturnType<typeof useDialog>
  toast: ReturnType<typeof useToast>
  renderer: ReturnType<typeof useRenderer>
  cwd: () => string
  showThinking: Accessor<boolean>
  showDetails: Accessor<boolean>
  showAssistantMetadata: Accessor<boolean>
}

export function answerCommands(input: MessageCommandsInput): SessionCommand[] {
  return [
    {
      title: "Copy last assistant message",
      value: "messages.copy",
      category: "Session",
      slash: {
        name: "copy",
      },
      run: () => {
        const revertID = input.session()?.revert?.messageID
        const lastAssistantMessage = input
          .messages()
          .findLast((msg) => msg.role === "assistant" && (!revertID || msg.id < revertID))
        if (!lastAssistantMessage) {
          input.toast.show({ message: t("session.noAssistantMessages"), variant: "error" })
          input.dialog.clear()
          return
        }

        const parts = input.sync.data.part[lastAssistantMessage.id] ?? []
        const textParts = parts.filter((part) => part.type === "text")
        if (textParts.length === 0) {
          input.toast.show({ message: t("session.noTextParts"), variant: "error" })
          input.dialog.clear()
          return
        }

        const text = textParts
          .map((part) => part.text)
          .join("\n")
          .trim()
        if (!text) {
          input.toast.show({
            message: t("session.noTextContent"),
            variant: "error",
          })
          input.dialog.clear()
          return
        }

        Clipboard.copy(text)
          .then(() => input.toast.show({ message: t("session.messageCopied"), variant: "success" }))
          .catch(() => input.toast.show({ message: t("session.copyFailed"), variant: "error" }))
        input.dialog.clear()
      },
    },

    {
      title: "Rate last assistant message helpful",
      value: "messages.feedback.up",
      category: "Session",
      run: () =>
        submitFeedback("up", input.dialog, { toast: input.toast, session: input.session, messages: input.messages }),
    },

    {
      title: "Rate last assistant message not helpful",
      value: "messages.feedback.down",
      category: "Session",
      run: () =>
        submitFeedback("down", input.dialog, { toast: input.toast, session: input.session, messages: input.messages }),
    },
  ]
}
