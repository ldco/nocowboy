import { Config, ConfigProvider, Context, Effect, Layer } from "effect"
import { ConfigService } from "@/effect/config-service"

const bool = (name: string) => Config.boolean(name).pipe(Config.withDefault(false))
const positiveInteger = (name: string) =>
  Config.number(name).pipe(
    Config.map((value) => (Number.isInteger(value) && value > 0 ? value : undefined)),
    Config.orElse(() => Config.succeed(undefined)),
  )
// nocowboy_change — like positiveInteger but accepts 0 (0 = disabled).
const nonNegativeInteger = (name: string) =>
  Config.number(name).pipe(
    Config.map((value) => (Number.isInteger(value) && value >= 0 ? value : undefined)),
    Config.orElse(() => Config.succeed(undefined)),
  )
const experimental = bool("NOCOWBOY_EXPERIMENTAL")
const enabledByExperimental = (name: string) =>
  Config.all({ experimental, enabled: bool(name) }).pipe(Config.map((flags) => flags.experimental || flags.enabled))

export class Service extends ConfigService.Service<Service>()("@nocowboy/RuntimeFlags", {
  autoShare: bool("NOCOWBOY_AUTO_SHARE"),
  pure: bool("NOCOWBOY_PURE"),
  // Developer mode — collect per-turn tool-call outcomes into local dev files.
  devMode: bool("NOCOWBOY_DEV_MODE"),
  disableDefaultPlugins: bool("NOCOWBOY_DISABLE_DEFAULT_PLUGINS"),
  disableChannelDb: bool("NOCOWBOY_DISABLE_CHANNEL_DB"),
  disableEmbeddedWebUi: bool("NOCOWBOY_DISABLE_EMBEDDED_WEB_UI"),
  disableExternalSkills: bool("NOCOWBOY_DISABLE_EXTERNAL_SKILLS"),
  disableLspDownload: bool("NOCOWBOY_DISABLE_LSP_DOWNLOAD"),
  skipMigrations: bool("NOCOWBOY_SKIP_MIGRATIONS"),
  disableClaudeCodePrompt: Config.all({
    broad: bool("NOCOWBOY_DISABLE_CLAUDE_CODE"),
    direct: bool("NOCOWBOY_DISABLE_CLAUDE_CODE_PROMPT"),
  }).pipe(Config.map((flags) => flags.broad || flags.direct)),
  disableClaudeCodeSkills: Config.all({
    broad: bool("NOCOWBOY_DISABLE_CLAUDE_CODE"),
    direct: bool("NOCOWBOY_DISABLE_CLAUDE_CODE_SKILLS"),
  }).pipe(Config.map((flags) => flags.broad || flags.direct)),
  enableExa: Config.all({
    experimental,
    enabled: bool("NOCOWBOY_ENABLE_EXA"),
    legacy: bool("NOCOWBOY_EXPERIMENTAL_EXA"),
  }).pipe(Config.map((flags) => flags.experimental || flags.enabled || flags.legacy)),
  enableParallel: Config.all({
    enabled: bool("NOCOWBOY_ENABLE_PARALLEL"),
    legacy: bool("NOCOWBOY_EXPERIMENTAL_PARALLEL"),
  }).pipe(Config.map((flags) => flags.enabled || flags.legacy)),
  enableExperimentalModels: bool("NOCOWBOY_ENABLE_EXPERIMENTAL_MODELS"),
  enableQuestionTool: bool("NOCOWBOY_ENABLE_QUESTION_TOOL"),
  experimentalScout: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_SCOUT"),
  experimentalBackgroundSubagents: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_BACKGROUND_SUBAGENTS"),
  experimentalLspTy: bool("NOCOWBOY_EXPERIMENTAL_LSP_TY"),
  experimentalLspTool: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_LSP_TOOL"),
  experimentalOxfmt: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_OXFMT"),
  experimentalPlanMode: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_PLAN_MODE"),
  experimentalEventSystem: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_EVENT_SYSTEM"),
  experimentalWorkspaces: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_WORKSPACES"),
  experimentalIconDiscovery: enabledByExperimental("NOCOWBOY_EXPERIMENTAL_ICON_DISCOVERY"),
  outputTokenMax: positiveInteger("NOCOWBOY_EXPERIMENTAL_OUTPUT_TOKEN_MAX"),
  bashDefaultTimeoutMs: positiveInteger("NOCOWBOY_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS"),
  // nocowboy_change — subagent hang watchdog env overrides (0 = disabled)
  streamIdleTimeoutMs: nonNegativeInteger("NOCOWBOY_STREAM_IDLE_TIMEOUT_MS"),
  streamFirstEventTimeoutMs: nonNegativeInteger("NOCOWBOY_STREAM_FIRST_EVENT_TIMEOUT_MS"),
  subagentStallTimeoutMs: nonNegativeInteger("NOCOWBOY_SUBAGENT_STALL_TIMEOUT_MS"),
  subagentMaxRuntimeMs: nonNegativeInteger("NOCOWBOY_SUBAGENT_MAX_RUNTIME_MS"),
  // nocowboy_change — total wall-clock bound for ONE LLM stream (whole turn,
  // not just between-events silence). 0 = disabled. Closes the "sparse
  // keep-alive tick" hang: provider emits events forever without content.
  streamMaxRuntimeMs: nonNegativeInteger("NOCOWBOY_STREAM_MAX_RUNTIME_MS"),
  client: Config.string("NOCOWBOY_CLIENT").pipe(Config.withDefault("cli")),
}) {}

export type Info = Context.Service.Shape<typeof Service>

const emptyConfigLayer = Service.defaultLayer.pipe(
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
  Layer.orDie,
)

export const layer = (overrides: Partial<Info> = {}) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const flags = yield* Service
      return Service.of({ ...flags, ...overrides })
    }),
  ).pipe(Layer.provide(emptyConfigLayer))

export const defaultLayer = Service.defaultLayer.pipe(Layer.orDie)

export * as RuntimeFlags from "./runtime-flags"
