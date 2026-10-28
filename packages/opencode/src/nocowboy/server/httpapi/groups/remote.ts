import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "@/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "@/server/routes/instance/httpapi/middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
} from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { described } from "@/server/routes/instance/httpapi/groups/metadata"

const root = "/remote"

export const RemoteStatus = Schema.Struct({
  enabled: Schema.Boolean,
  connected: Schema.Boolean,
  url: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Literals(["env", "legacy-env", "config", "default"])),
  lastError: Schema.optional(Schema.String),
})

/** Configuration failures (missing/empty/malformed gateway_url) are retryable 400s. */
export class RemoteEnableError extends Schema.ErrorClass<RemoteEnableError>("RemoteEnableError")(
  {
    name: Schema.Literal("RemoteEnableError"),
    data: Schema.Struct({ message: Schema.String }),
  },
  { httpApiStatus: 400 },
) {}

/** Credential failures keep the 401 status but now carry an actionable message. */
export class RemoteAuthError extends Schema.ErrorClass<RemoteAuthError>("RemoteAuthError")(
  {
    name: Schema.Literal("RemoteAuthError"),
    data: Schema.Struct({ message: Schema.String }),
  },
  { httpApiStatus: 401 },
) {}

/** Unexpected relay failures surface their cause instead of a bare 401. */
export class RemoteFailureError extends Schema.ErrorClass<RemoteFailureError>("RemoteFailureError")(
  {
    name: Schema.Literal("RemoteFailureError"),
    data: Schema.Struct({ message: Schema.String }),
  },
  { httpApiStatus: 500 },
) {}

export const RemotePaths = {
  enable: `${root}/enable`,
  disable: `${root}/disable`,
  status: `${root}/status`,
} as const

export const RemoteApi = HttpApi.make("remote")
  .add(
    HttpApiGroup.make("remote")
      .add(
        HttpApiEndpoint.post("enable", RemotePaths.enable, {
          query: WorkspaceRoutingQuery,
          success: described(RemoteStatus, "Remote connection enabled"),
          error: [RemoteEnableError, RemoteAuthError, RemoteFailureError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "remote.enable",
            summary: "Enable remote connection",
            description:
              "Enable the WebSocket connection to the configured NoCowboy relay gateway for real-time session relay and commands.",
          }),
        ),
        HttpApiEndpoint.post("disable", RemotePaths.disable, {
          query: WorkspaceRoutingQuery,
          success: described(RemoteStatus, "Remote connection disabled"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "remote.disable",
            summary: "Disable remote connection",
            description: "Close the remote WebSocket connection to the NoCowboy relay gateway.",
          }),
        ),
        HttpApiEndpoint.get("status", RemotePaths.status, {
          query: WorkspaceRoutingQuery,
          success: described(RemoteStatus, "Remote connection status"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "remote.status",
            summary: "Get remote connection status",
            description: "Get the configured relay gateway, connection state, and last error.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "remote",
          description: "NoCowboy remote relay connection routes.",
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
