/**
 * Transcript output: copy the whole session or export it to a file or editor.
 */

import { Clipboard } from "@tui/util/clipboard"
import { t } from "@tui/context/i18n"
import { formatTranscript } from "@tui/util/transcript"
import * as Editor from "@tui/util/editor"
import path from "path"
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

import type { MessageCommandsInput } from "./messages"

export function copySessionCommands(input: MessageCommandsInput): SessionCommand[] {
  return [
    {
      title: "Copy session transcript",
      value: "session.copy",
      category: "Session",
      slash: {
        name: "copy-session",
      },
      run: async () => {
        try {
          const sessionData = input.session()
          if (!sessionData) return
          const allMessages = await input.sdk.client.session.messages(
            { sessionID: sessionData.id },
            { throwOnError: true },
          )
          const sessionMessages = allMessages.data.map((msg) => ({
            info: msg.info,
            parts: msg.parts,
          }))
          const transcript = formatTranscript(sessionData, sessionMessages, {
            thinking: input.showThinking(),
            toolDetails: input.showDetails(),
            assistantMetadata: input.showAssistantMetadata(),
            providers: input.sync.data.provider,
          })
          await Clipboard.copy(transcript)
          input.toast.show({ message: t("session.transcriptCopied"), variant: "success" })
        } catch {
          input.toast.show({ message: t("session.transcriptCopyFailed"), variant: "error" })
        }
        input.dialog.clear()
      },
    },
  ]
}

export function exportSessionCommands(input: MessageCommandsInput): SessionCommand[] {
  return [
    {
      title: "Export session transcript",
      value: "session.export",
      category: "Session",
      slash: {
        name: "export",
      },
      run: async () => {
        try {
          const sessionData = input.session()
          if (!sessionData) return

          const defaultFilename = `session-${sessionData.id.slice(0, 8)}.md`

          const options = await DialogExportOptions.show(
            input.dialog,
            defaultFilename,
            input.showThinking(),
            input.showDetails(),
            input.showAssistantMetadata(),
            false,
          )

          if (options === null) return

          const allMessages = await input.sdk.client.session.messages(
            { sessionID: sessionData.id },
            { throwOnError: true },
          )
          const sessionMessages = allMessages.data.map((msg) => ({
            info: msg.info,
            parts: msg.parts,
          }))

          const transcript = formatTranscript(sessionData, sessionMessages, {
            thinking: options.thinking,
            toolDetails: options.toolDetails,
            assistantMetadata: options.assistantMetadata,
            providers: input.sync.data.provider,
          })

          if (options.openWithoutSaving) {
            // Just open in editor without saving
            await Editor.open({ value: transcript, renderer: input.renderer })
          } else {
            const exportDir = input.cwd()
            const filename = options.filename.trim()
            const filepath = path.join(exportDir, filename)

            await Filesystem.write(filepath, transcript)

            // Open with EDITOR if available
            const result = await Editor.open({ value: transcript, renderer: input.renderer })
            if (result !== undefined) {
              await Filesystem.write(filepath, result)
            }

            input.toast.show({ message: t("session.exported", { file: filename }), variant: "success" })
          }
        } catch {
          input.toast.show({ message: t("session.exportFailed"), variant: "error" })
        }
        input.dialog.clear()
      },
    },
  ]
}
