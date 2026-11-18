// Composition: the provider service over its per-instance state. The state
// build lives in `./init`; this file wires services, API methods and defaults.

import { Effect, Layer } from "effect"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { InstanceState } from "@/effect/instance-state"
import { EffectBridge } from "@/effect/bridge"
import { Config } from "@/config/config"
import { Env } from "../env"
import { Auth } from "../auth"
import { Plugin } from "../plugin"
import * as ModelsDev from "./models"
import * as ModelsRefresh from "@/nocowboy/provider/models-refresh"
import { Service } from "./service-def"
import { log } from "./helpers"
import { buildState } from "./init"
import { serviceMethods } from "./service"
import { selectMethods } from "./select"
import type { State } from "./init/context"

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const config = yield* Config.Service
    const auth = yield* Auth.Service
    const env = yield* Env.Service
    const plugin = yield* Plugin.Service
    const modelsDevSvc = yield* ModelsDev.Service
    const runtimeFlags = yield* RuntimeFlags.Service

    const state = yield* InstanceState.make<State>(() =>
      Effect.gen(function* () {
        using _ = log.time("state")
        // Debug-only phase attribution: the first `/provider` and
        // `/config/providers` of a cold start block on this instance build, so
        // every step that can hold them is named instead of guessed.
        const phases: Record<string, number> = {}
        let phaseStarted = Date.now()
        const mark = (name: string) => {
          const now = Date.now()
          phases[name] = now - phaseStarted
          phaseStarted = now
        }
        const bridge = yield* EffectBridge.make()
        const modelsDevStarted = Date.now()
        const cfg = yield* config.get()
        const modelsDev = yield* modelsDevSvc.get()
        log.debug("modelsDev", { duration: Date.now() - modelsDevStarted })
        mark("modelsDev")

        // load plugins first so config() hook runs before reading cfg.provider
        const pluginsStarted = Date.now()
        const plugins = yield* plugin.list()
        log.debug("plugins", { duration: Date.now() - pluginsStarted, count: plugins.length })
        mark("plugins")

        const auths = yield* auth.all().pipe(Effect.orDie)
        const envs = yield* env.all()
        const dep = {
          auth: (id: string) => auth.get(id).pipe(Effect.orDie),
          config: () => config.get(),
          env: () => env.all(),
          get: (key: string) => env.get(key),
        }

        return yield* buildState({
          cfg,
          modelsDev,
          runtimeFlags,
          plugins,
          auths,
          envs,
          auth,
          bridge,
          dep,
          mark,
          phases,
        })
      }),
    )
    yield* ModelsRefresh.watch(state)

    const list = Effect.fn("Provider.list")(() => InstanceState.use(state, (s) => s.providers))
    const catalog = Effect.fn("Provider.catalog")(() => InstanceState.use(state, (s) => s.catalog()))
    const getters = serviceMethods({ state, env, runtimeFlags })
    const selection = selectMethods({ state, config, fs, getModel: getters.getModel })

    return Service.of({ list, catalog, ...getters, ...selection })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Env.defaultLayer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Auth.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(ModelsDev.defaultLayer),
    Layer.provide(RuntimeFlags.defaultLayer),
  ),
)
