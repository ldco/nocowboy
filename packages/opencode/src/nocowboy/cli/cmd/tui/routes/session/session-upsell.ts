/**
 * The retry upsell: a free-tier or account-rate-limit retry opens the Go upsell
 * dialog once per window, unless the user asked not to see it again.
 */

import type { useEvent } from "@tui/context/event"
import type { useKV } from "@tui/context/kv"
import type { useDialog } from "@tui/ui/dialog"
import type { SessionRoute } from "@tui/context/route"
import { DialogRetryAction } from "@/nocowboy/cli/cmd/tui/component/dialog-retry-action"
import { GO_UPSELL_WINDOW, goUpsellKeys } from "./session-promo"

export type SessionUpsellInput = {
  route: SessionRoute
  event: ReturnType<typeof useEvent>
  kv: ReturnType<typeof useKV>
  dialog: ReturnType<typeof useDialog>
}

export function watchSessionUpsell(input: SessionUpsellInput) {
  input.event.on("session.status", (evt) => {
    if (evt.properties.sessionID !== input.route.sessionID) return
    if (evt.properties.status.type !== "retry") return
    if (!evt.properties.status.action) return
    if (input.dialog.stack.length > 0) return

    const keys = goUpsellKeys(evt.properties.status.action)
    if (!keys) return

    const seen = input.kv.get(keys.lastSeenAt)
    if (typeof seen === "number" && Date.now() - seen < GO_UPSELL_WINDOW) return

    if (input.kv.get(keys.dontShow)) return

    void DialogRetryAction.show(input.dialog, evt.properties.status.action).then((dontShowAgain) => {
      if (dontShowAgain) input.kv.set(keys.dontShow, true)
      input.kv.set(keys.lastSeenAt, Date.now())
    })
  })
}
