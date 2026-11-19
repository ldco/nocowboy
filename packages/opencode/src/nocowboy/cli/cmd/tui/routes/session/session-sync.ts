/**
 * Session bootstrap: follow the route, restore the workspace the session belongs
 * to, reconnect the editor and reload the transcript. A session that no longer
 * exists on the server falls back to the home screen with a toast.
 */

import { createEffect, untrack } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { useEditorContext } from "@tui/context/editor"
import type { useProject } from "@tui/context/project"
import type { RouteContext, SessionRoute } from "@tui/context/route"
import type { useSDK } from "@tui/context/sdk"
import type { useSync } from "@tui/context/sync"
import type { useToast } from "@tui/ui/toast"
import { t } from "@tui/context/i18n"
import { errorMessage } from "@/util/error"

export type SessionSyncInput = {
  route: SessionRoute
  sync: ReturnType<typeof useSync>
  sdk: ReturnType<typeof useSDK>
  project: ReturnType<typeof useProject>
  editor: ReturnType<typeof useEditorContext>
  toast: ReturnType<typeof useToast>
  navigate: RouteContext["navigate"]
  scroll: () => ScrollBoxRenderable
}

export function createSessionSync(input: SessionSyncInput) {
  createEffect(() => {
    const sessionID = input.route.sessionID
    void (async () => {
      const previousWorkspace = untrack(() => input.project.workspace.current())
      if (!sessionID || !sessionID.startsWith("ses")) return
      const result = await input.sdk.client.session.get({ sessionID }, { throwOnError: true })
      if (!result.data) {
        input.toast.show({
          message: t("session.notFound", { session: sessionID }),
          variant: "error",
          duration: 5000,
        })
        input.navigate({ type: "home" })
        return
      }

      if (result.data.workspaceID !== previousWorkspace) {
        input.project.workspace.set(result.data.workspaceID)

        // Sync all the data for this workspace. Note that this
        // workspace may not exist anymore which is why this is not
        // fatal. If it doesn't we still want to show the session
        // (which will be non-interactive)
        try {
          await input.sync.bootstrap({ fatal: false })
        } catch {
          /* non-fatal: the session stays visible */
        }
      }
      input.editor.reconnect(result.data.directory)
      if (sessionID) await input.sync.session.sync(sessionID)
      const scroll = input.scroll()
      if (input.route.sessionID === sessionID && scroll) scroll.scrollBy(100_000)
    })().catch((error) => {
      if (input.route.sessionID !== sessionID) return
      input.toast.show({
        message: errorMessage(error),
        variant: "error",
        duration: 5000,
      })
      input.navigate({ type: "home" })
    })
  })
}
