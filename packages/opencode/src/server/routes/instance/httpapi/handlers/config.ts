import { Config } from "@/config/config"
const fetchDefaultModel = async () => null
import { Auth } from "@/auth"
import { ModelID, ProviderID } from "@/provider/schema"
import { filterPromptTrainingModels, nonEmptyProviders } from "@/nocowboy/provider/model-filter"
import { Provider } from "@/provider/provider"
import * as InstanceState from "@/effect/instance-state"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { markInstanceForDisposal } from "../lifecycle"
import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "config.http" })

export const configHandlers = HttpApiBuilder.group(InstanceHttpApi, "config", (handlers) =>
  Effect.gen(function* () {
    const providerSvc = yield* Provider.Service
    const configSvc = yield* Config.Service

    const get = Effect.fn("ConfigHttpApi.get")(function* () {
      return yield* configSvc.get()
    })

    const update = Effect.fn("ConfigHttpApi.update")(function* (ctx) {
      yield* configSvc.update(ctx.payload)
      yield* markInstanceForDisposal(yield* InstanceState.context)
      return ctx.payload
    })

    const warnings = Effect.fn("ConfigHttpApi.warnings")(function* () {
      return yield* configSvc.warnings()
    })

    const providers = Effect.fn("ConfigHttpApi.providers")(function* () {
      const started = Date.now()
      if (process.env.NOCOWBOY_BOOT_DIAG === "empty") return { providers: [], default: {} }
      const config = yield* configSvc.get()
      const listed = yield* providerSvc.list()
      const listedMs = Date.now() - started
      const providers = filterPromptTrainingModels(listed, config.hide_prompt_training_models === true)
      const defaults = Provider.defaultModelIDs(nonEmptyProviders(providers))

      if (providers[ProviderID.nocowboy]) {
        const auth = yield* Auth.Service
        const info = yield* auth.get("kilo").pipe(Effect.mapError(() => new HttpApiError.Unauthorized({})))
        const token = info?.type === "oauth" ? info.access : info?.key
        const organizationId = info?.type === "oauth" ? info.accountId : undefined
        const model = yield* Effect.promise(() => fetchDefaultModel())
        if (model && providers[ProviderID.nocowboy]?.models[model]) defaults[ProviderID.nocowboy] = ModelID.make(model)
      }

      const publicProviders = Object.values(providers).map(Provider.toPublicInfo)
      log.debug("providers", {
        duration: Date.now() - started,
        listedMs,
        providers: publicProviders.length,
      })
      return {
        providers: publicProviders,
        default: defaults,
      }
    })

    return handlers
      .handle("get", get)
      .handle("update", update)
      .handle("warnings", warnings)
      .handle("providers", providers)
  }),
)
