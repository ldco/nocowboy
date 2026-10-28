import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "@/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
} from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { described } from "@/server/routes/instance/httpapi/groups/metadata"

const root = "/webpush"

export const WebPushKeys = Schema.Struct({
  p256dh: Schema.String.annotate({ description: "Base64url uncompressed P-256 public key (65 bytes)" }),
  auth: Schema.String.annotate({ description: "Base64url 16-byte subscription auth secret" }),
})

export const WebPushSubscribePayload = Schema.Struct({
  endpoint: Schema.String.annotate({ description: "Push service endpoint from PushSubscription" }),
  keys: WebPushKeys,
  userAgent: Schema.optional(Schema.String),
})

export const WebPushUnsubscribePayload = Schema.Struct({
  endpoint: Schema.String,
})

export const WebPushVapid = Schema.Struct({
  publicKey: Schema.String.annotate({ description: "Base64url raw VAPID public key for applicationServerKey" }),
})

export const WebPushStored = Schema.Struct({
  id: Schema.String,
  endpoint: Schema.String,
  createdAt: Schema.Number,
})

export const WebPushRemoved = Schema.Struct({
  removed: Schema.Boolean,
})

/** Subscribe failures carry the reason, so a client sees why the endpoint was rejected. */
export class WebPushSubscribeError extends Schema.ErrorClass<WebPushSubscribeError>("WebPushSubscribeError")(
  {
    name: Schema.Literal("WebPushSubscribeError"),
    data: Schema.Struct({ message: Schema.String }),
  },
  { httpApiStatus: 400 },
) {}

export const WebPushPaths = {
  vapid: `${root}/vapid`,
  subscribe: `${root}/subscribe`,
  unsubscribe: `${root}/unsubscribe`,
} as const

export const WebPushApi = HttpApi.make("webpush")
  .add(
    HttpApiGroup.make("webpush")
      .add(
        HttpApiEndpoint.get("vapid", WebPushPaths.vapid, {
          query: WorkspaceRoutingQuery,
          success: described(WebPushVapid, "VAPID public key for this server"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "webpush.vapid",
            summary: "Get VAPID public key",
            description:
              "Returns the server's local VAPID public key. The private key never leaves the local state file.",
          }),
        ),
        HttpApiEndpoint.post("subscribe", WebPushPaths.subscribe, {
          query: WorkspaceRoutingQuery,
          payload: WebPushSubscribePayload,
          success: described(WebPushStored, "Device subscription stored"),
          error: [WebPushSubscribeError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "webpush.subscribe",
            summary: "Store a device push subscription",
            description:
              "Stores endpoint and encryption keys for one device. Re-subscribing the same endpoint replaces its keys.",
          }),
        ),
        HttpApiEndpoint.post("unsubscribe", WebPushPaths.unsubscribe, {
          query: WorkspaceRoutingQuery,
          payload: WebPushUnsubscribePayload,
          success: described(WebPushRemoved, "Device removed"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "webpush.unsubscribe",
            summary: "Remove a device push subscription",
            description: "Removes the subscription for this endpoint. Idempotent.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "webpush",
          description: "Web Push subscriptions for approvals that need a human.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "NoCowboy HttpApi",
      version: "0.0.1",
      description: "NoCowboy HttpApi surface.",
    }),
  )
