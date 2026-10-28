import { Cause, Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { EffectBridge } from "@/effect/bridge"
import { Gateway } from "@/nocowboy-sessions/gateway"
import { Sessions } from "@/nocowboy-sessions/sessions"
import { InstanceHttpApi } from "@/server/routes/instance/httpapi/api"
import {
  RemoteAuthError,
  RemoteEnableError,
  RemoteFailureError,
} from "@/nocowboy/server/httpapi/groups/remote"

function remoteEnableEffect(error: Gateway.EnableFailure) {
  if (error.status === 400)
    return new RemoteEnableError({ name: "RemoteEnableError", data: { message: error.message } })
  if (error.status === 401)
    return new RemoteAuthError({ name: "RemoteAuthError", data: { message: error.message } })
  return new RemoteFailureError({ name: "RemoteFailureError", data: { message: error.message } })
}

export const remoteHandlers = HttpApiBuilder.group(InstanceHttpApi, "remote", (handlers) =>
  Effect.gen(function* () {
    const enable = Effect.fn("RemoteHttpApi.enable")(function* () {
      yield* EffectBridge.fromPromise(() => Sessions.enableRemote()).pipe(
        Effect.catchCause((cause) =>
          Effect.fail(remoteEnableEffect(Gateway.classifyEnableFailure(Cause.squash(cause)))),
        ),
      )
      return yield* Effect.promise(() => Sessions.remoteStatusReport())
    })

    const disable = Effect.fn("RemoteHttpApi.disable")(function* () {
      yield* Effect.sync(() => Sessions.disableRemote())
      return yield* Effect.promise(() => Sessions.remoteStatusReport())
    })

    const status = Effect.fn("RemoteHttpApi.status")(function* () {
      return yield* Effect.promise(() => Sessions.remoteStatusReport())
    })

    return handlers.handle("enable", enable).handle("disable", disable).handle("status", status)
  }),
)
