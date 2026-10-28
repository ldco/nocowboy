import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { WebPush } from "@/nocowboy/webpush"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import { WebPushSubscribeError } from "../groups/webpush"
import type { WebPushSubscribePayload, WebPushUnsubscribePayload } from "../groups/webpush"

export const webPushHandlers = HttpApiBuilder.group(InstanceHttpApi, "webpush", (handlers) =>
  Effect.gen(function* () {
    const push = yield* WebPush.Service

    const vapid = Effect.fn("WebPushHttpApi.vapid")(function* () {
      return { publicKey: push.vapidPublicKey() }
    })

    const subscribe = Effect.fn("WebPushHttpApi.subscribe")(function* (ctx: {
      payload: typeof WebPushSubscribePayload.Type
    }) {
      try {
        const stored = push.subscribe(ctx.payload)
        // First enrollment after a cold start: the bootstrap skipped the
        // subscriber because there was no state file yet.
        push.ensureStarted()
        return { id: stored.id, endpoint: stored.endpoint, createdAt: stored.createdAt }
      } catch (error) {
        return yield* new WebPushSubscribeError({
          name: "WebPushSubscribeError",
          data: { message: error instanceof Error ? error.message : "invalid push subscription" },
        })
      }
    })

    const unsubscribe = Effect.fn("WebPushHttpApi.unsubscribe")(function* (ctx: {
      payload: typeof WebPushUnsubscribePayload.Type
    }) {
      return { removed: push.unsubscribe(ctx.payload.endpoint) }
    })

    return handlers.handle("vapid", vapid).handle("subscribe", subscribe).handle("unsubscribe", unsubscribe)
  }),
)
