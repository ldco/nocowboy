/**
 * Session identity commands: share and its consent, and compaction.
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

export type SessionOpsInput = {
  route: SessionRoute
  session: () => Session | undefined
  sync: ReturnType<typeof useSync>
  sdk: ReturnType<typeof useSDK>
  dialog: ReturnType<typeof useDialog>
  toast: ReturnType<typeof useToast>
  kv: ReturnType<typeof useKV>
  local: ReturnType<typeof useLocal>
  scroll: () => ScrollBoxRenderable
  prompt: () => PromptRef | undefined
}

export function sessionShareCommands(input: SessionOpsInput): SessionCommand[] {
  return [
    {
      title: input.session()?.share?.url ? "Copy share link" : "Share session",
      value: "session.share",
      suggested: input.route.type === "session",
      category: "Session",
      enabled: input.sync.data.config.share !== "disabled",
      slash: {
        name: "share",
      },
      run: async () => {
        const copy = (url: string) =>
          Clipboard.copy(url)
            .then(() => input.toast.show({ message: t("session.shareCopied"), variant: "success" }))
            .catch(() => input.toast.show({ message: t("session.shareCopyFailed"), variant: "error" }))
        const url = input.session()?.share?.url
        if (url) {
          await copy(url)
          input.dialog.clear()
          return
        }
        if (!input.kv.get("share_consent", false)) {
          const ok = await DialogConfirm.show(
            input.dialog,
            t("session.shareConsentTitle"),
            t("session.shareConsentBody"),
          )
          if (ok !== true) return
          input.kv.set("share_consent", true)
        }
        await input.sdk.client.session
          .share({
            sessionID: input.route.sessionID,
          })
          .then((res) => copy(res.data!.share!.url))
          .catch((error) => {
            input.toast.show({
              message: error instanceof Error ? error.message : t("session.shareFailed"),
              variant: "error",
            })
          })
        input.dialog.clear()
      },
    },

    {
      title: "Unshare session",
      value: "session.unshare",
      category: "Session",
      enabled: !!input.session()?.share?.url,
      slash: {
        name: "unshare",
      },
      run: async () => {
        await input.sdk.client.session
          .unshare({
            sessionID: input.route.sessionID,
          })
          .then(() => input.toast.show({ message: t("session.unshared"), variant: "success" }))
          .catch((error) => {
            input.toast.show({
              message: error instanceof Error ? error.message : t("session.unshareFailed"),
              variant: "error",
            })
          })
        input.dialog.clear()
      },
    },
  ]
}

export function sessionCompactCommands(input: SessionOpsInput): SessionCommand[] {
  return [
    {
      title: "Compact session",
      value: "session.compact",
      category: "Session",
      slash: {
        name: "compact",
        aliases: ["summarize"],
      },
      run: () => {
        const selectedModel = input.local.model.current()
        if (!selectedModel) {
          input.toast.show({
            variant: "warning",
            message: t("session.compactNoProvider"),
            duration: 3000,
          })
          return
        }
        void input.sdk.client.session.summarize({
          sessionID: input.route.sessionID,
          modelID: selectedModel.modelID,
          providerID: selectedModel.providerID,
        })
        input.dialog.clear()
      },
    },
  ]
}
