import * as Log from "@nocowboy/core/util/log"
import path from "path"
import { pathToFileURL } from "url"
import os from "os"
import { mergeDeep } from "remeda"
import { Global } from "@nocowboy/core/global"
import fsNode from "fs/promises"
import { NamedError } from "@nocowboy/core/util/error"
import { Flag } from "@nocowboy/core/flag/flag"
import { Auth } from "../auth"
import { Env } from "../env"
import { applyEdits, findNodeAtLocation, modify, parseTree } from "jsonc-parser"
import { InstallationLocal, InstallationVersion } from "@nocowboy/core/installation/version"
import { existsSync } from "fs"
import { GlobalBus } from "@/bus/global"
import { Event } from "../server/event"
import { Account } from "@/account/account"
import { isRecord } from "@/util/record"
import type { ConsoleState } from "./console-state"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { InstanceState } from "@/effect/instance-state"
import { Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import { EffectFlock } from "@nocowboy/core/util/effect-flock"
import { containsPath, type InstanceContext } from "../project/instance-context"
import { validateContextProfile } from "../nocowboy/session/context-profile" // nocowboy_change - context profile validation
import { NonNegativeInt, PositiveInt, type DeepMutable } from "@nocowboy/core/schema"
import { ConfigAgent } from "./agent"
import { ConfigAttachment } from "./attachment"
import { ConfigCommand } from "./command"
import { ConfigFormatter } from "./formatter"
import { ConfigLayout } from "./layout"
import { ConfigLSP } from "./lsp"
import { ConfigManaged } from "./managed"
import { ConfigMCP } from "./mcp"
import { ConfigModelID } from "./model-id"
import { ConfigParse } from "./parse"
import { ConfigPaths } from "./paths"
import { ConfigPermission } from "./permission"
import { ConfigPlugin } from "./plugin"
import { ConfigProvider } from "./provider"
import { sanitizeProviderConfig } from "@/nocowboy/config/provider-models" // nocowboy_change - tolerate malformed model entries
import { ConfigReference } from "./reference"
import { ConfigServer } from "./server"
import { ConfigSkills } from "./skills"
import { ConfigVariable } from "./variable"
import { Npm } from "@nocowboy/core/npm"
import z from "zod"
import { ZodOverride } from "@nocowboy/core/effect-zod"
import { NoCowboyConfig } from "../nocowboy/config/config"
import { sanitizeProjectConfigText } from "../nocowboy/config/mcp-headers"
import { addConfigSchema } from "./schema-stamp"
import { NoCowboyDefaultPlugins } from "@/nocowboy/config/default-plugins"
import { NoCowboyGlobalConfigStamp } from "@/nocowboy/config/global-stamp"
import {
  IndexingConfig as NoCowboyIndexingConfig,
  IndexingSchema as NoCowboyIndexingSchema,
} from "@nocowboy/indexing/config"
import { unique } from "remeda"

const log = Log.create({ service: "config" })

// Custom merge function that concatenates array fields instead of replacing them
// Keep remeda's deep conditional merge type out of hot config-loading paths; TS profiling showed it dominates here.
function mergeConfig(target: Info, source: Info): Info {
  return mergeDeep(target, source) as Info
}

function mergeConfigConcatArrays(target: Info, source: Info, trusted = true): Info {
  const merged = trusted ? mergeConfig(target, source) : NoCowboyConfig.mergeProject(target, source) // untrusted project layers drop inherited headers on MCP URL retargets
  if (target.instructions && source.instructions) {
    merged.instructions = Array.from(new Set([...target.instructions, ...source.instructions]))
  }
  return merged
}

function normalizeLoadedConfig(data: unknown, source: string) {
  if (!isRecord(data)) return data
  const copy = NoCowboyConfig.retireLanceDBConfig(NoCowboyConfig.retireIndexingFlag({ ...data }, source), source)
  // nocowboy_change - a malformed provider model entry must not fail the whole
  // config decode: drop the bad entry, keep the rest, report each drop.
  for (const error of sanitizeProviderConfig(copy as Record<string, unknown>)) {
    log.warn("provider model entry ignored — malformed", {
      path: source,
      provider: error.provider,
      model: error.model,
      message: error.message,
    })
  }
  const hadLegacy = "theme" in copy || "keybinds" in copy || "tui" in copy
  if (!hadLegacy) return copy
  delete copy.theme
  delete copy.keybinds
  delete copy.tui
  log.warn("tui keys in opencode config are deprecated; move them to tui.json", { path: source })
  return copy
}

export const Warning = z.object({
  path: z.string(),
  message: z.string(),
  detail: z.string().optional(),
})
export type Warning = z.infer<typeof Warning>

const { caught: caughtWarning } = NoCowboyConfig

async function substituteWellKnownRemoteConfig(input: { value: unknown; dir: string; source: string }) {
  if (!isRecord(input.value) || typeof input.value.url !== "string") return

  // nocowboy_change - well-known org config is a trusted source (upstream b793bf788f)
  const url = await ConfigVariable.substitute({
    text: input.value.url,
    type: "virtual",
    dir: input.dir,
    source: input.source,
    trusted: true,
  })
  const headers = isRecord(input.value.headers)
    ? Object.fromEntries(
        await Promise.all(
          Object.entries(input.value.headers)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string")
            .map(async ([key, value]) => [
              key,
              await ConfigVariable.substitute({
                text: value,
                type: "virtual",
                dir: input.dir,
                source: input.source,
                trusted: true,
              }),
            ]),
        ),
      )
    : undefined
  // nocowboy_change end

  return { url, headers }
}

async function resolveLoadedPlugins<T extends { plugin?: ConfigPlugin.Spec[] }>(config: T, filepath: string) {
  if (!config.plugin) return config
  for (let i = 0; i < config.plugin.length; i++) {
    // Normalize path-like plugin specs while we still know which config file declared them.
    // This prevents `./plugin.ts` from being reinterpreted relative to some later merge location.
    config.plugin[i] = await ConfigPlugin.resolvePluginSpec(config.plugin[i], filepath)
  }
  return config
}

export type Layout = ConfigLayout.Layout

export const Indexing = NoCowboyIndexingConfig
export type Indexing = z.infer<typeof Indexing>

const LogLevelRef = Schema.Literals(["DEBUG", "INFO", "WARN", "ERROR"]).annotate({
  identifier: "LogLevel",
  description: "Log level",
})
const Percent = Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100))

const IndexingRef = NoCowboyIndexingSchema.annotate({ [ZodOverride]: NoCowboyIndexingConfig })

/** Audit sandbox settings: the worker policy plus audit-only bounds. */
const AuditSandboxSettingsSchema = Schema.Struct({
  mode: Schema.optional(Schema.Literals(["auto", "git", "docker", "off"])),
  network: Schema.optional(Schema.Struct({ allow: Schema.optional(Schema.mutable(Schema.Array(Schema.String))) })),
  docker: Schema.optional(Schema.Struct({ image: Schema.optional(Schema.String) })),
  waiver: Schema.optional(
    Schema.Struct({
      owner: Schema.String,
      reason: Schema.String,
      expires: Schema.String,
    }),
  ),
  command_timeout_ms: Schema.optional(Schema.Finite),
  repro_timeout_ms: Schema.optional(Schema.Finite),
  max_output_chars: Schema.optional(Schema.Finite),
  temp_dir: Schema.optional(Schema.String),
})

/** One spend ceiling. Every bound is optional; an absent one is unbounded. */
const AuditBudgetLimitsSchema = Schema.Struct({
  max_cost_usd: Schema.optional(Schema.Finite),
  max_tokens: Schema.optional(Schema.Finite),
  max_calls: Schema.optional(Schema.Finite),
  wall_ms: Schema.optional(Schema.Finite),
})

/** Audit spend budget per scope, plus the behaviour on exhaustion. */
const AuditBudgetSettingsSchema = Schema.Struct({
  run: Schema.optional(AuditBudgetLimitsSchema),
  domain: Schema.optional(AuditBudgetLimitsSchema),
  batch: Schema.optional(AuditBudgetLimitsSchema),
  item: Schema.optional(AuditBudgetLimitsSchema),
  on_exceed: Schema.optional(Schema.Literals(["downgrade", "abort", "skip"])),
  downgrade_model: Schema.optional(ConfigModelID),
})

/** Detector/specialist models for one audit domain. */
const AuditDomainSettingsSchema = Schema.Struct({
  model: Schema.optional(ConfigModelID),
  specialist_model: Schema.optional(ConfigModelID),
  fallback_model: Schema.optional(ConfigModelID),
  agent: Schema.optional(Schema.String),
})

/** Egress rule for code and evidence sent to an audit model. */
const AuditEgressSettingsSchema = Schema.Struct({
  regime: Schema.optional(Schema.Literals(["default", "152-fz"])),
  allow_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  deny_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  domestic_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  redact: Schema.optional(Schema.Boolean),
})

export const Info = Schema.Struct({
  $schema: Schema.optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.optional(Schema.String).annotate({
    description: "Default shell to use for terminal and bash tool",
  }),
  logLevel: Schema.optional(LogLevelRef).annotate({ description: "Log level" }),
  server: Schema.optional(ConfigServer.Server).annotate({
    description: "Server configuration for the kilo serve command",
  }),
  command: Schema.optional(Schema.Record(Schema.String, ConfigCommand.Info)).annotate({
    description: "Command configuration, see https://nocowboy.dev/docs/customize/workflows",
  }),
  skills: Schema.optional(ConfigSkills.Info).annotate({ description: "Additional skill folder paths" }),
  reference: Schema.optional(ConfigReference.Info).annotate({
    description: "Named git or local directory references that can be mentioned as @alias or @alias/path",
  }),
  watcher: Schema.optional(
    Schema.Struct({
      ignore: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
    }),
  ),
  snapshot: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable or disable snapshot tracking. When false, filesystem snapshots are not recorded and undoing or reverting will not undo/redo file changes. Defaults to true.",
  }),
  // User-facing plugin config is stored as Specs; provenance gets attached later while configs are merged.
  plugin: Schema.optional(Schema.mutable(Schema.Array(ConfigPlugin.Spec))),
  share: Schema.optional(Schema.Literals(["manual", "auto", "disabled"])).annotate({
    description:
      "Control sharing behavior:'manual' allows manual sharing via commands, 'auto' enables automatic sharing, 'disabled' disables all sharing",
  }),
  autoshare: Schema.optional(Schema.Boolean).annotate({
    description: "@deprecated Use 'share' field instead. Share newly created sessions automatically",
  }),
  autoupdate: Schema.optional(Schema.Union([Schema.Boolean, Schema.Literal("notify")])).annotate({
    description:
      "Automatically update to the latest version. Set to true to auto-update, false to disable, or 'notify' to show update notifications",
  }),
  disabled_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Disable providers that are loaded automatically",
  }),
  enabled_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "When set, ONLY these providers will be enabled. All other providers will be ignored",
  }),
  // NOTE: Any new nocowboy_change key added to Config.Info must also be mirrored in
  // apps/web/src/app/config.json/extras.ts in the cloud repo, otherwise
  // $schema: https://nocowboy.dev/config.json will not recognize it.
  remote_control: Schema.optional(Schema.Boolean).annotate({
    description: "Enable remote control of sessions via NoCowboy Cloud. Equivalent to running /remote on startup.",
  }),
  gateway_url: Schema.optional(Schema.String).annotate({
    description:
      "NoCowboy relay gateway base URL used by remote control and session share/ingest. " +
      "Defaults to https://relay.nocowboy.dev. Override with NOCOWBOY_GATEWAY_URL " +
      "(legacy: NOCOWBOY_SESSION_INGEST_URL). An empty or invalid value fails with an actionable error.",
  }),
  auto_collapse_reasoning: Schema.optional(Schema.Boolean).annotate({
    description: "Automatically collapse reasoning blocks after the agent finishes writing them",
  }),
  indexing: Schema.optional(IndexingRef).annotate({ description: "Codebase indexing configuration" }),
  dev_mode: Schema.optional(
    Schema.Struct({
      path: Schema.optional(Schema.String).annotate({
        description:
          "Directory for developer-mode tool-call statistics. Relative paths resolve against the project directory. Defaults to the global ~/.local/share/nocowboy/dev directory. Collection itself is controlled by NOCOWBOY_DEV_MODE.",
      }),
    }),
  ).annotate({ description: "Developer-mode tool-call statistics (NOCOWBOY_DEV_MODE)" }),
  console: Schema.optional(
    Schema.Struct({
      context_sidebar_width: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 250, maximum: 800 })).annotate({
          description: "Width of the NoCowboy Console project context sidebar in pixels",
        }),
      ),
      diff_style: Schema.optional(Schema.Literals(["unified", "split"])).annotate({
        description: "Default diff layout in NoCowboy Console project reviews",
      }),
    }),
  ).annotate({ description: "NoCowboy Console user interface configuration" }),
  terminal_command_display: Schema.optional(Schema.Literals(["expanded", "collapsed"])).annotate({
    description: "Controls whether terminal command blocks are expanded or collapsed by default in the VS Code chat UI",
  }),
  code_edit_display: Schema.optional(Schema.Literals(["expanded", "collapsed"])).annotate({
    description:
      "Controls whether code edit and diff blocks are expanded or collapsed by default in the VS Code chat UI",
  }),
  hide_prompt_training_models: Schema.optional(Schema.Boolean).annotate({
    description: "Hide NoCowboy Gateway models that may train on your prompts from model listings",
  }),
  model: Schema.optional(Schema.NullOr(ConfigModelID)).annotate({
    description: "Model to use in the format of provider/model, eg anthropic/claude-2",
  }),
  small_model: Schema.optional(Schema.NullOr(ConfigModelID)).annotate({
    description: "Small model to use for tasks like title generation in the format of provider/model",
  }),
  subagent_model: Schema.optional(Schema.NullOr(ConfigModelID)).annotate({
    description:
      "Default model for task-tool subagents in the format of provider/model. If unset or unavailable, subagents inherit the calling agent model.",
  }),
  subagent_variant: Schema.optional(Schema.NullOr(Schema.String)).annotate({
    description: "Default model variant for task-tool subagents when subagent_model is configured.",
  }),
  subagent_variant_overrides: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
  ).annotate({
    description:
      "Model-specific variant overrides for task-tool subagents, keyed by provider/model. Valid overrides take precedence over saved, agent-specific, and inherited variants.",
  }),
  default_agent: Schema.optional(Schema.NullOr(Schema.String)).annotate({
    description:
      "Default agent to use when none is specified. Must be a primary agent. Falls back to 'code' if not set or if the specified agent is invalid.",
  }),
  review: Schema.optional(
    Schema.Struct({
      cascade: Schema.optional(
        Schema.Struct({
          enabled: Schema.optional(Schema.Boolean),
          map: Schema.optional(Schema.Record(Schema.String, ConfigModelID)),
          second_phase: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
      quality: Schema.optional(
        Schema.Struct({
          sample_every: Schema.optional(PositiveInt).annotate({
            description:
              "Every Nth APPROVED item goes to an adversarial re-review by a different model; all high-risk domains are always sampled (default: 5).",
          }),
          precision_threshold: Schema.optional(
            Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1)),
          ).annotate({
            description:
              "Reviewer precision below this fraction opens a backlog ticket instead of failing silently (default: 0.8).",
          }),
        }),
      ),
    }),
  ).annotate({
    description:
      "Cross-model review cascade: pick the reviewer model from the author model family and optionally run a second review phase. The quality guard samples approvals for adversarial re-review and records reviewer precision.",
  }),
  audit: Schema.optional(
    Schema.Struct({
      sandbox: Schema.optional(AuditSandboxSettingsSchema),
      verify: Schema.optional(
        Schema.Struct({
          agent: Schema.optional(Schema.String),
          model: Schema.optional(ConfigModelID),
          permissions: Schema.optional(
            Schema.mutable(
              Schema.Array(
                Schema.Struct({
                  permission: Schema.String,
                  pattern: Schema.String,
                  action: Schema.Union([Schema.Literal("allow"), Schema.Literal("deny"), Schema.Literal("ask")]),
                }),
              ),
            ),
          ),
          allow_repro: Schema.optional(Schema.Boolean),
          repro_timeout_ms: Schema.optional(Schema.Finite),
          timeout_ms: Schema.optional(Schema.Finite),
          retries: Schema.optional(Schema.Finite),
        }),
      ),
      semantic: Schema.optional(
        Schema.Struct({
          agent: Schema.optional(Schema.String),
          model: Schema.optional(ConfigModelID),
          timeout_ms: Schema.optional(Schema.Finite),
          retries: Schema.optional(Schema.Finite),
          max_cost_usd: Schema.optional(Schema.Finite),
          max_tokens: Schema.optional(Schema.Finite),
          max_symbols: Schema.optional(Schema.Finite),
          max_edges: Schema.optional(Schema.Finite),
        }),
      ),
      domains: Schema.optional(Schema.Record(Schema.String, AuditDomainSettingsSchema)).annotate({
        description:
          "Per-domain detector model and optional specialist. Keys are audit domains (security, ui-ux, design, …). When a domain names no model, audit.semantic.model and the model authority decide.",
      }),
      report: Schema.optional(
        Schema.Struct({
          agent: Schema.optional(Schema.String),
          model: Schema.optional(ConfigModelID),
        }),
      ).annotate({ description: "Model used for audit synthesis/report; defaults to the detector." }),
      egress: Schema.optional(AuditEgressSettingsSchema).annotate({
        description:
          "Egress rule for audit context. regime \"152-fz\" forbids foreign providers unless listed under domestic_providers; redaction runs before any prompt is sent (forced on in that regime).",
      }),
      budget: Schema.optional(AuditBudgetSettingsSchema).annotate({
        description:
          "Audit spend budget per run/domain/batch (a routed cell)/item (one model call). on_exceed is downgrade, abort or skip; an exhausted budget yields unchecked coverage, never clean.",
      }),
      orchestrator: Schema.optional(
        Schema.Struct({
          domains: Schema.optional(
            Schema.mutable(
              Schema.Array(Schema.Union([Schema.Literal("project"), Schema.Literal("completion")])),
            ),
          ),
          concurrency: Schema.optional(Schema.Finite),
          max_duration_ms: Schema.optional(Schema.Finite),
          max_tokens: Schema.optional(Schema.Finite),
          max_cost_usd: Schema.optional(Schema.Finite),
          resume: Schema.optional(Schema.Boolean),
        }),
      ).annotate({
        description:
          "Audit orchestrator: the domains a bare `audit project-audit --all` runs, how many may run at once, the shared wall-clock/token/USD budget, and whether a completed domain resumes from the checkpoint.",
      }),
    }),
  ).annotate({
    description:
      "Adversarial finding verification, the live semantic pass and the audit model policy. verify: the independent verifier agent/model, an optional read-only permission ruleset (validated; writes are always refused), whether it may run a repro, the repro hard timeout (default 120000ms), and the live verifier call timeout/retries. semantic: the model/agent that reviews graph slices, per-subsystem timeout and retries, the cumulative USD and token budgets, and the slice symbol/edge caps. domains: per-domain detector/specialist models. report: the synthesis model. egress: provider allow/deny/domestic list and the 152-ФЗ regime. budget: per-run/domain/batch/item spend limits and the exhausted-budget behaviour. orchestrator: the domains a bare `audit project-audit --all` runs, how many may run at once, the shared wall-clock/token/USD budget, and whether a completed domain resumes from the checkpoint.",
  }),
  budget: Schema.optional(
    Schema.Struct({
      max_cost_usd: Schema.optional(Schema.Finite),
      max_tokens: Schema.optional(Schema.Finite),
      warn_at_percent: Schema.optional(Schema.Finite),
      on_exceed: Schema.optional(Schema.Union([Schema.Literal("abort"), Schema.Literal("downgrade")])),
      downgrade_model: Schema.optional(ConfigModelID),
      max_rss_mb: Schema.optional(Schema.Finite),
      admission_wait_ms: Schema.optional(Schema.Finite),
    }),
  ).annotate({
    description:
      "Per-session cost budget, plus the process memory ceiling. Before a turn runs, compare the session's cumulative cost/tokens against these caps and warn, downgrade to a cheaper model, or abort. max_rss_mb is the process-wide RSS ceiling in MiB; on exceed NoCowboy drops idle caches and refuses to start new heavy subsystems (indexing, MCP proxies) instead of letting the laptop OOM. On a host without a harness scope there is no default cap (ADR-016): the ceiling follows cgroup memory.high sharing when present, and admission refuses to grow only on real system pressure; set max_rss_mb for an explicit cap. admission_wait_ms bounds how long a new LLM step waits for the budget to recover (0 = wait until it does; the instance is never killed by the budget).",
  }),
  balance: Schema.optional(
    Schema.Struct({
      auto_refresh: Schema.optional(Schema.Boolean),
      refresh_minutes: Schema.optional(Schema.NullOr(Schema.Finite)),
      warning_usd: Schema.optional(Schema.NullOr(Schema.Finite)),
      error_usd: Schema.optional(Schema.NullOr(Schema.Finite)),
      hidden_providers: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ).annotate({
    description:
      "Provider balance dashboard. auto_refresh refreshes the open dashboard (default true), refresh_minutes sets the interval (default 5), warning_usd/error_usd color thresholds, and hidden_providers is a comma-separated list of provider ids to omit.",
  }),
  // nocowboy_change - context profile: budget how much of a (large) model window a task may occupy
  context_profile: Schema.optional(
    Schema.Union([Schema.Literal("compact"), Schema.Literal("standard"), Schema.Literal("deep")]),
  ).annotate({
    description:
      'Context budgeting profile. "standard" (default) keeps the compaction threshold; "compact" narrows the window to 50%; "deep" uses up to 90% on models with a window ≥512k and requires budget.max_tokens (deep context without a budget is rejected).',
  }),
  username: Schema.optional(Schema.String).annotate({
    description: "Custom username to display in conversations instead of system username",
  }),
  mode: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        build: Schema.optional(ConfigAgent.Info),
        plan: Schema.optional(ConfigAgent.Info),
      }),
      [Schema.Record(Schema.String, ConfigAgent.Info)],
    ),
  ).annotate({ description: "@deprecated Use `agent` field instead." }),
  agent: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        build: Schema.optional(ConfigAgent.Info),
        debug: Schema.optional(ConfigAgent.Info),
        // specialized (internal)
        title: Schema.optional(ConfigAgent.Info),
        summary: Schema.optional(ConfigAgent.Info),
        compaction: Schema.optional(ConfigAgent.Info),
      }),
      [Schema.Record(Schema.String, ConfigAgent.Info)],
    ),
  ).annotate({ description: "Agent configuration, see https://nocowboy.dev/docs/customize/custom-subagents" }),
  provider: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(ConfigProvider.Info))).annotate({
    description: "Custom provider configurations and model overrides",
  }),
  mcp: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Union([
        ConfigMCP.Info,
        // Matches the legacy `{ enabled: false }` form used to disable a server.
        Schema.Struct({ enabled: Schema.Boolean }),
      ]),
    ),
  ).annotate({ description: "MCP (Model Context Protocol) server configurations" }),
  formatter: Schema.optional(ConfigFormatter.Info).annotate({
    description:
      "Enable or configure formatters. Omit or set to false to disable, true to enable built-ins, or an object to enable built-ins with overrides.",
  }),
  lsp: Schema.optional(ConfigLSP.Info).annotate({
    description:
      "Enable or configure LSP servers. Omit or set to false to disable, true to enable built-ins, or an object to enable built-ins with overrides.",
  }),
  instructions: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Additional instruction files or patterns to include",
  }),
  lang: Schema.optional(Schema.String).annotate({
    description:
      "Language for system prompts and UI localization. 'ru' enables Russian prompts, YandexGPT/GigaChat support. Omit or set to 'en' for English.",
  }),
  layout: Schema.optional(ConfigLayout.Layout).annotate({ description: "@deprecated Always uses stretch layout." }),
  permission: Schema.optional(ConfigPermission.Info),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  attachment: Schema.optional(ConfigAttachment.Info).annotate({
    description: "Attachment processing configuration, including image size limits and resizing behavior",
  }),
  enterprise: Schema.optional(
    Schema.Struct({
      url: Schema.optional(Schema.String).annotate({ description: "Enterprise URL" }),
    }),
  ),
  commit_message: NoCowboyConfig.CommitMessageSchema,
  tool_output: Schema.optional(
    Schema.Struct({
      max_lines: Schema.optional(PositiveInt).annotate({
        description: "Maximum lines of tool output before it is truncated and saved to disk (default: 2000)",
      }),
      max_bytes: Schema.optional(PositiveInt).annotate({
        description: "Maximum bytes of tool output before it is truncated and saved to disk (default: 51200)",
      }),
    }),
  ).annotate({
    description:
      "Thresholds for truncating tool output. When output exceeds either limit, the full text is written to the truncation directory and a preview is returned.",
  }),
  worktree: Schema.optional(
    Schema.Struct({
      timeout_ms: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Hard timeout for one worktree git command (default: 120000).",
      }),
      cleanup_timeout_ms: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Timeout for worktree cleanup commands such as `worktree remove` (default: 60000).",
      }),
      verify_timeout_ms: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Timeout for one worktree verification command and the level-A roadmap audit (default: 600000).",
      }),
      stall_ms: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Warn when a worktree command produces no output for this long (default: 60000).",
      }),
    }),
  ).annotate({
    description:
      "Worktree merge/cleanup timeouts. A hung git process is killed at the timeout; the stall warning appears while it is still running so the UI can offer a force kill.",
  }),

  roadmap: Schema.optional(
    Schema.Struct({
      metadata_paths: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
        description:
          "Extra repository paths a roadmap stage may change in the trunk besides the built-in roadmap metadata (docs/roadmap.json, docs/ROADMAP.md, docs/features, docs/attestations, ...). Name the project's own generated docs, e.g. docs/README.md and public/llms.txt. A path that is not listed here still counts as foreign trunk drift.",
      }),
      metadata_generate: Schema.optional(Schema.String).annotate({
        description:
          "Project command that regenerates the derived docs from docs/roadmap.json, run before the stage metadata commit (e.g. \"bun run docs:generate\"). A failure is a warning, never a lost metadata commit.",
      }),
      pipeline: Schema.optional(Schema.Boolean).annotate({
        description:
          "Per-item pipeline (worker -> reviewer -> review_verdict -> merge) on the harness turn boundary. Default true; set false to drive review and merge from the conductor instead. This is an explicit project setting — it never depends on the contents of docs/roadmap.json (ADR-026).",
      }),
    }),
  ).annotate({
    description:
      "Roadmap stage to trunk metadata contract: which generated files the harness may commit and which command regenerates them. Narrow on purpose — the drift gate keeps refusing unlisted paths.",
  }),
  multi_runner: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean).annotate({
        description:
          "Opt-in multi-runner mode: several interchangeable runner processes share one durable item queue and one short trunk-writer mutex. Default false — one coordinator.",
      }),
      runner_id: Schema.optional(Schema.String).annotate({
        description: "Override the runner id (default: the session id). Status and refusals name this id.",
      }),
      lease_ms: Schema.optional(PositiveInt).annotate({
        description: "Item/runner claim TTL in milliseconds (default 120000). An expired claim returns the item to the queue.",
      }),
      heartbeat_ms: Schema.optional(PositiveInt).annotate({
        description: "Claim and runner-record heartbeat cadence in milliseconds (default lease_ms / 3).",
      }),
      orphan_policy: Schema.optional(Schema.Literals(["keep", "abort"])).annotate({
        description:
          'What to do with a worktree whose runner lease expired: "keep" resumes it on the next claim (default), "abort" discards it through worktree abort.',
      }),
      max_runners: Schema.optional(PositiveInt).annotate({
        description: "Hard cap on live runner processes sharing the queue (default 8).",
      }),
    }),
  ).annotate({
    description:
      "Multi-runner mode (opt-in). Requires the workspace-lease primitive (a shared git common dir); the mode refuses to start without it. Default remains one coordinator.",
  }),
  governor: Schema.optional(
    Schema.Struct({
      heavy_concurrency: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description:
          "Maximum heavy commands (test, typecheck, audit, build) running at once; the rest wait and the wait is recorded (default: 4).",
      }),
      provider_concurrency: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Maximum concurrent model calls across every session and subagent (default: 6).",
      }),
      provider_per_hour: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Model calls admitted per rolling hour, shared by all subagents (default: 240).",
      }),
      provider_max_retries: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description:
          "Retries allowed after a provider 429 before the governor stops the loop; the cap is shared per cooldown window, so a retry storm is impossible (default: 3).",
      }),
      provider_base_backoff_ms: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "First backoff step after a 429, before exponential growth and jitter (default: 1000).",
      }),
      provider_max_backoff_ms: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Backoff ceiling and storm cooldown after repeated 429s (default: 30000).",
      }),
      port_range_start: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "First port assigned to an isolated e2e/Playwright run (default: 41000).",
      }),
      port_range_size: Schema.optional(Schema.NullOr(PositiveInt)).annotate({
        description: "Ports scanned when allocating an isolated e2e environment (default: 200).",
      }),
    }),
  ).annotate({
    description:
      "Resource governor: a global semaphore for heavy commands, a shared provider token bucket with 429 backoff, and isolated e2e ports/DBs. Raising parallelism must not become thrashing.",
  }),
  sandbox: Schema.optional(
    Schema.Struct({
      mode: Schema.optional(Schema.Literals(["auto", "git", "docker", "off"])).annotate({
        description:
          'Worker execution isolation for roadmap/autopilot items: "auto" (git isolation, docker for risk: high), "git" (files only), "docker" (container, worktree as the only mount, no network), "off" (human waiver only).',
      }),
      network: Schema.optional(
        Schema.Struct({
          allow: Schema.optional(Schema.Array(Schema.String)).annotate({
            description: "Extra egress hosts allowed for the worker, in addition to the package-registry defaults.",
          }),
        }),
      ).annotate({ description: "Worker network policy: deny by default, explicit allowlist." }),
      docker: Schema.optional(
        Schema.Struct({
          image: Schema.optional(Schema.String).annotate({ description: "Container image for docker mode (default: oven/bun:1)." }),
        }),
      ),
      waiver: Schema.optional(
        Schema.Struct({
          owner: Schema.String,
          reason: Schema.String,
          expires: Schema.String.annotate({ description: "ISO date after which the waiver no longer applies." }),
        }),
      ).annotate({
        description: 'Human waiver required for mode "off": owner, reason and an ISO expiry. Completion audit reports every waived item.',
      }),
    }),
  ).annotate({
    description:
      "Worker sandbox profile applied by worktree start: env scrub of production/cloud credentials, egress allowlist and optional Docker isolation.",
  }),
  feedback: Schema.optional(
    Schema.Struct({
      verbosity: Schema.optional(Schema.Literals(["min", "normal", "verbose"])).annotate({
        description:
          "How much live operation detail the TUI shows: min = start/end only, normal = key steps and the last lines (default), verbose = full output.",
      }),
      activity_log: Schema.optional(Schema.Boolean).annotate({
        description: "Show the persistent Activity tab with every running and recent operation (default: true).",
      }),
    }),
  ).annotate({
    description:
      "Live operation feedback: streaming output, progress warnings and the persistent Activity log. The system must never look frozen.",
  }),
  progress: Schema.optional(
    Schema.Struct({
      stall_ms: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 86_400_000 })),
      ).annotate({
        description:
          "Mark an active agent stalled after this many milliseconds without a progress fact (default: 600000, range: 1000..86400000).",
      }),
      loop_repeats: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 100 }))).annotate({
        description: "Repeated identical progress facts that count as a loop in the problems view (default: 5, range: 2..100).",
      }),
      loop_window_ms: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 86_400_000 })),
      ).annotate({
        description: "Window in which repeated facts are compared for loop detection (default: 600000, range: 1000..86400000).",
      }),
    }),
  ).annotate({
    description:
      "Deterministic progress-stall detection for active agents. A tool call in flight and a pending permission/question are never reported as stalled.",
  }),
  compaction: Schema.optional(
    Schema.Struct({
      auto: Schema.optional(Schema.Boolean).annotate({
        description: "Enable automatic compaction when context is full (default: true)",
      }),
      threshold_percent: Schema.optional(Schema.NullOr(Percent)).annotate({
        description: "Percentage of the model window that triggers automatic compaction; the reserved buffer still applies if it fires sooner.",
      }),
      prune: Schema.optional(Schema.Boolean).annotate({
        description: "Enable pruning of old tool outputs (default: true)",
      }),
      tail_turns: Schema.optional(NonNegativeInt).annotate({
        description:
          "Number of recent user turns, including their following assistant/tool responses, to keep verbatim during compaction (default: 2)",
      }),
      preserve_recent_tokens: Schema.optional(NonNegativeInt).annotate({
        description: "Maximum number of tokens from recent turns to preserve verbatim after compaction",
      }),
      reserved: Schema.optional(NonNegativeInt).annotate({
        description: "Token buffer for compaction. Leaves enough window to avoid overflow during compaction.",
      }),
      max_context_tokens: Schema.optional(NonNegativeInt).annotate({
        description:
          "Absolute context ceiling in tokens, regardless of the model window, for the standard/compact profiles. 0 disables the ceiling. Default: 160000.",
      }),
      idle: Schema.optional(
        Schema.Struct({
          enabled: Schema.optional(Schema.Boolean).annotate({
            description: "Compact a long conversation while it is idle so the next message re-sends a summary, not the full history (default: true)",
          }),
          idle_ms: Schema.optional(NonNegativeInt).annotate({
            description: "Idle time before idle compaction fires, in ms; 0 disables. Default: 300000 (a typical prompt-cache TTL).",
          }),
          cache_ttl_ms: Schema.optional(NonNegativeInt).annotate({
            description: "Assumed prompt-cache lifetime in ms, used to report whether the cache expired. Default: 300000.",
          }),
          threshold_percent: Schema.optional(Schema.NullOr(Percent)).annotate({
            description:
              "Percentage of the model window that triggers idle compaction for a main session. Defaults to compaction.threshold_percent, or 80% when unset.",
          }),
          subagent_threshold_percent: Schema.optional(Schema.NullOr(Percent)).annotate({
            description:
              "Percentage of the model window for a subagent session. A subagent can only narrow the parent session's window: values above it are clamped down.",
          }),
        }),
      ).annotate({
        description:
          "Idle compaction thresholds. Separate limits for a main session and a subagent; a subagent may only lower its window, never raise the parent's.",
      }),
    }),
  ),
  experimental: Schema.optional(
    Schema.Struct({
      disable_paste_summary: Schema.optional(Schema.Boolean),
      batch_tool: Schema.optional(Schema.Boolean).annotate({ description: "Enable the batch tool" }),
      codebase_search: Schema.optional(Schema.Boolean).annotate({ description: "Enable AI-powered codebase search" }),
      speech_to_text_model: Schema.optional(Schema.String).annotate({
        description: "Speech-to-text transcription model ID to use for voice input",
      }),
      openTelemetry: Schema.Boolean.pipe(Schema.optional, Schema.withDecodingDefault(Effect.succeed(true))).annotate({
        description: "Enable telemetry. Set to false to opt-out.",
      }),
      primary_tools: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
        description: "Tools that should only be available to primary agents.",
      }),
      continue_loop_on_deny: Schema.optional(Schema.Boolean).annotate({
        description: "Continue the agent loop when a tool call is denied",
      }),
      mcp_timeout: Schema.optional(PositiveInt).annotate({
        description: "Timeout in milliseconds for model context protocol (MCP) requests",
      }),
      permission_timeout: Schema.optional(PositiveInt).annotate({
        description:
          "Permission timeout in milliseconds. If the user doesn't respond within this window, the permission is auto-denied. Set to 0 to disable.",
      }),
      permission_timeout_by_tool: Schema.optional(
        Schema.Record(Schema.String, PositiveInt),
      ).annotate({
        description:
          "Tool-specific permission timeouts. Key is tool name pattern (e.g. 'bash', 'edit', 'write'). Falls back to permission_timeout if not set.",
      }),
      // nocowboy_change — capability-based edit-tool selection (replaces model-name checks)
      tool_capabilities: Schema.optional(
        Schema.Struct({
          edit: Schema.optional(
            Schema.mutable(
              Schema.Array(
                Schema.Struct({
                  match: Schema.String,
                  tool: Schema.Literals(["edit", "apply_patch"]),
                }),
              ),
            ),
          ),
          default_edit_tool: Schema.optional(Schema.Literals(["edit", "apply_patch"])),
        }),
      ).annotate({
        description:
          "Select the edit tool by model capability instead of model name. `edit` is an ordered list of { match (glob over providerID/modelID), tool } rules; the first match wins, else default_edit_tool.",
      }),
      // nocowboy_change — subagent hang watchdog timeouts (0 = disabled)
      stream_idle_timeout_ms: Schema.optional(NonNegativeInt).annotate({
        description:
          "Abort an LLM stream when no event arrives within this many milliseconds. Prevents a silently stalled provider from hanging forever. Set to 0 to disable. Default: 300000 (5 minutes).",
      }),
      stream_first_event_timeout_ms: Schema.optional(NonNegativeInt).annotate({
        description:
          "Abort an LLM stream when the provider sends NO first event within this many milliseconds (time-to-first-event). Separate from stream_idle_timeout_ms: a large prompt can legitimately prefill for minutes before the first token, and killing that aborts healthy requests. Set to 0 to disable the first-event budget. Default: 600000 (10 minutes).",
      }),
      subagent_stall_timeout_ms: Schema.optional(NonNegativeInt).annotate({
        description:
          "Cancel a subagent that produces no progress (no stream events, no tool completion) for this many milliseconds, and report the stall to the parent. Set to 0 to disable. Default: 600000 (10 minutes).",
      }),
      subagent_max_runtime_ms: Schema.optional(NonNegativeInt).annotate({
        description:
          "Absolute wall-clock cap for a subagent in milliseconds, regardless of activity. Set to 0 to disable. Default: 0.",
      }),
      // nocowboy_change — hard per-tool wall-clock deadlines. A tool call has
      // no upper bound otherwise (incident 2026-11-04: 67 minutes `running`).
      tool_timeout_ms: Schema.optional(PositiveInt).annotate({
        description:
          "Hard wall-clock deadline for one tool call in milliseconds. Default 20 minutes; worktree 30, completion_audit 65, task 60. Interactive tools (question, suggest) are exempt. 0 is not accepted: a call is never unbounded.",
      }),
      tool_timeout_by_tool: Schema.optional(Schema.Record(Schema.String, PositiveInt)).annotate({
        description:
          "Per-tool overrides for the tool deadline, keyed by tool id (e.g. { \"worktree\": 1800000 }). Takes precedence over tool_timeout_ms and defaults.",
      }),
    }),
  ),
}).annotate({ identifier: "Config" })

// Uses the shared `DeepMutable` from `@nocowboy/core/schema`. See the definition
// there for why the local variant is needed over `Types.DeepMutable` from
// effect-smol (the upstream version collapses `unknown` to `{}`).
export type Info = DeepMutable<Schema.Schema.Type<typeof Info>> & {
  // plugin_origins is derived state, not a persisted config field. It keeps each winning plugin spec together
  // with the file and scope it came from so later runtime code can make location-sensitive decisions.
  plugin_origins?: ConfigPlugin.Origin[]
}

type State = {
  config: Info
  directories: string[]
  deps: Fiber.Fiber<void, never>[]
  warnings: Warning[]
  consoleState: ConsoleState
}

export interface Interface {
  readonly get: () => Effect.Effect<Info>
  readonly getGlobal: () => Effect.Effect<Info>
  readonly getConsoleState: () => Effect.Effect<ConsoleState>
  readonly update: (config: Info) => Effect.Effect<void>
  readonly updateGlobal: (
    config: Info,
    options?: { dispose?: boolean },
  ) => Effect.Effect<{ info: Info; changed: boolean }>
  readonly invalidate: () => Effect.Effect<void>
  readonly directories: () => Effect.Effect<string[]>
  readonly waitForDependencies: () => Effect.Effect<void>
  readonly warnings: () => Effect.Effect<Warning[]>
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/Config") {}

function globalConfigFile() {
  const candidates = ["nocowboy.jsonc", "nocowboy.json", "opencode.jsonc", "opencode.json", "config.json"].map((file) =>
    path.join(Global.Path.config, file),
  )
  for (const file of candidates) {
    if (existsSync(file)) return file
  }
  return candidates[0]
}

function patchJsonc(input: string, patch: unknown, path: string[] = []): string {
  if (!isRecord(patch)) {
    const edits = modify(input, path, patch === null ? undefined : patch, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
      },
    })
    return applyEdits(input, edits)
  }

  // scalar (e.g. permission.bash is "ask" as a string), jsonc-parser cannot
  // add child keys to it. Detect this case and replace the whole node with
  // the patch object in a single modify() call instead of recursing.
  // For permission keys, promote the scalar to { "*": scalarValue } so the
  // wildcard default is preserved. For other keys, replace directly.
  if (path.length > 0) {
    const tree = parseTree(input)
    const node = tree && findNodeAtLocation(tree, path)
    if (node && node.type !== "object") {
      const isPermissionKey = path[0] === "permission" && path.length === 2
      const replacement = isPermissionKey ? { "*": node.value, ...patch } : patch
      const edits = modify(input, path, replacement, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      })
      return applyEdits(input, edits)
    }
  }

  return Object.entries(patch).reduce((result, [key, value]) => patchJsonc(result, value, [...path, key]), input)
}

function writable(info: Info) {
  const { plugin_origins: _plugin_origins, ...next } = info
  return next
}

function writableGlobal(info: Info) {
  const next = writable(info)
  // When a user changes config from a value back to default in the Desktop app, we don't want to leave a blank `"shell": "",` key
  if ("shell" in next && next.shell === "") return { ...next, shell: undefined }
  return next
}

export const ConfigDirectoryTypoError = NamedError.create("ConfigDirectoryTypoError", {
  path: Schema.String,
  dir: Schema.String,
  suggestion: Schema.String,
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const authSvc = yield* Auth.Service
    const accountSvc = yield* Account.Service
    const env = yield* Env.Service
    const npmSvc = yield* Npm.Service

    const readConfigFile = (filepath: string) => fs.readFileStringSafe(filepath).pipe(Effect.orDie)

    const loadConfig = Effect.fnUntraced(function* (
      text: string,
      options: { path: string; original?: string } | { dir: string; source: string }, // nocowboy_change - original preserves file text
      // nocowboy_change start - trusted allows {env:}; fileScope confines untrusted {file:} reads to a root
      trusted?: boolean,
      fileScope?: ConfigVariable.FileScope,
      // nocowboy_change end
    ) {
      const source = "path" in options ? options.path : options.source
      const expanded = yield* Effect.promise(() =>
        ConfigVariable.substitute(
          "path" in options // nocowboy_change
            ? { text, type: "path", path: options.path, trusted, fileScope }
            : { text, type: "virtual", ...options, trusted, fileScope },
        ),
      )
      const parsed = ConfigParse.jsonc(expanded, source)
      const data = ConfigParse.schema(Info, normalizeLoadedConfig(parsed, source), source)
      if (!("path" in options)) return data

      yield* Effect.promise(() => resolveLoadedPlugins(data, options.path))
      if (!data.$schema) {
        // nocowboy_change - addConfigSchema uses modify(..., getInsertionIndex: 0): comment-first JSONC stays intact, existing schema never rewritten
        data.$schema = "https://nocowboy.dev/config.json"
        const updated = addConfigSchema(options.original ?? text)
        if (updated) yield* fs.writeFileString(options.path, updated).pipe(Effect.catch(() => Effect.void))
      }
      return data
    })

    const loadFile = Effect.fnUntraced(function* (
      filepath: string,
      trusted?: boolean, // nocowboy_change
      fileScope?: ConfigVariable.FileScope, // nocowboy_change
      configWarnings?: Warning[], // nocowboy_change - collect MCP header warnings
    ) {
      log.info("loading", { path: filepath })
      const text = yield* readConfigFile(filepath)
      if (!text) return {} as Info
      const guarded = sanitizeProjectConfigText(text, filepath, trusted === false) // nocowboy_change - drop MCP header vars
      if (configWarnings) configWarnings.push(...guarded.warnings)
      return yield* loadConfig(guarded.text, { path: filepath, original: text }, trusted, fileScope)
    })

    let globalStamp = ""

    const loadGlobal = Effect.fnUntraced(function* () {
      yield* Effect.promise(() => NoCowboyConfig.migrateBashPermission())
      yield* Effect.promise(() => NoCowboyConfig.migrateRemoveDaemonConfig())
      globalStamp = yield* NoCowboyGlobalConfigStamp.read(fs, Global.Path.config)
      let result: Info = {}
      // Seed the default global config with the schema for editor completion, but avoid writing when the user
      // explicitly routes config through env-provided paths or content.
      if (!Flag.NOCOWBOY_CONFIG && !Flag.NOCOWBOY_CONFIG_DIR && !Flag.NOCOWBOY_CONFIG_CONTENT) {
        const file = globalConfigFile()
        if (!existsSync(file)) {
          yield* fs
            .writeWithDirs(file, JSON.stringify({ $schema: "https://nocowboy.dev/config.json" }, null, 2))
            .pipe(Effect.catch(() => Effect.void))
        }
      }
      // nocowboy_change - global config is user-owned and trusted to resolve {file:}/{env:} tokens
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "config.json"), true))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "nocowboy.json"), true))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "nocowboy.jsonc"), true))

      const legacy = path.join(Global.Path.config, "config")
      if (existsSync(legacy)) {
        yield* Effect.promise(() =>
          import(pathToFileURL(legacy).href, { with: { type: "toml" } })
            .then(async (mod) => {
              const { provider, model, ...rest } = mod.default
              if (provider && model) result.model = `${provider}/${model}`
              result["$schema"] = "https://nocowboy.dev/config.json"
              result = mergeConfig(result, rest)
              await fsNode.writeFile(path.join(Global.Path.config, "config.json"), JSON.stringify(result, null, 2))
              await fsNode.unlink(legacy)
            })
            .catch(() => {}),
        )
      }

      globalStamp = yield* NoCowboyGlobalConfigStamp.read(fs, Global.Path.config)
      return result
    })

    const [cachedGlobal, invalidateGlobal] = yield* Effect.cachedInvalidateWithTTL(
      loadGlobal().pipe(
        Effect.tapError((error) =>
          Effect.sync(() => log.error("failed to load global config, using defaults", { error: String(error) })),
        ),
        Effect.orElseSucceed((): Info => ({})),
      ),
      Duration.infinity,
    )

    const refreshGlobal = Effect.fnUntraced(function* () {
      const stamp = yield* NoCowboyGlobalConfigStamp.read(fs, Global.Path.config)
      if (!globalStamp || stamp === globalStamp) return false
      globalStamp = stamp
      yield* invalidateGlobal
      return true
    })

    const getGlobal = Effect.fn("Config.getGlobal")(function* () {
      yield* refreshGlobal()
      return yield* cachedGlobal
    })

    const ensureGitignore = Effect.fn("Config.ensureGitignore")(function* (dir: string) {
      const gitignore = path.join(dir, ".gitignore")
      const hasIgnore = yield* fs.existsSafe(gitignore)
      if (!hasIgnore) {
        yield* fs
          .writeFileString(
            gitignore,
            [
              "node_modules",
              "package.json",
              "package-lock.json",
              "pnpm-lock.yaml",
              "bun.lock",
              "yarn.lock",
              ".gitignore",
              "agent-manager.json",
            ].join("\n"),
          )
          .pipe(
            Effect.catchIf(
              (e) => e.reason._tag === "PermissionDenied" || e.reason._tag === "NotFound",
              () => Effect.void,
            ),
          )
      }
    })

    const loadInstanceState = Effect.fn("Config.loadInstanceState")(
      function* (ctx: InstanceContext) {
        const warnings: Warning[] = []
        // nocowboy_change - untrusted project config may only read files inside this root
        // (worktree, or directory for non-git projects). Ported from upstream b793bf788f.
        const projectRoot = ctx.worktree === "/" ? ctx.directory : ctx.worktree
        const auth = yield* authSvc.all().pipe(Effect.orDie)

        let result: Info = {}
        const legacy = yield* Effect.promise(() =>
          NoCowboyConfig.loadLegacyConfigs({
            projectDir: ctx.directory,
            merge: mergeConfigConcatArrays,
          }),
        )
        result = mergeConfigConcatArrays(result, legacy.config)
        warnings.push(...legacy.warnings)

        const orgModes = yield* Effect.promise(() => NoCowboyConfig.loadOrganizationModes(auth))
        if (Object.keys(orgModes.agents).length > 0) {
          result = mergeConfigConcatArrays(result, { agent: orgModes.agents })
        }
        warnings.push(...orgModes.warnings)

        const consoleManagedProviders = new Set<string>()
        let activeOrgName: string | undefined

        const pluginScopeForSource = Effect.fnUntraced(function* (source: string) {
          if (source.startsWith("http://") || source.startsWith("https://")) return "global"
          if (source === "NOCOWBOY_CONFIG_CONTENT") return "local"
          if (containsPath(source, ctx)) return "local"
          return "global"
        })

        const mergePluginOrigins = Effect.fnUntraced(function* (
          source: string,
          // mergePluginOrigins receives raw Specs from one config source, before provenance for this merge step
          // is attached.
          list: ConfigPlugin.Spec[] | undefined,
          // Scope can be inferred from the source path, but some callers already know whether the config should
          // behave as global or local and can pass that explicitly.
          kind?: ConfigPlugin.Scope,
        ) {
          if (!list?.length) return
          const hit = kind ?? (yield* pluginScopeForSource(source))
          // Merge newly seen plugin origins with previously collected ones, then dedupe by plugin identity while
          // keeping the winning source/scope metadata for downstream installs, writes, and diagnostics.
          const plugins = ConfigPlugin.deduplicatePluginOrigins([
            ...(result.plugin_origins ?? []),
            ...list.map((spec) => ({ spec, source, scope: hit })),
          ])
          result.plugin = plugins.map((item) => item.spec)
          result.plugin_origins = plugins
        })

        const merge = Effect.fnUntraced(function* (source: string, next: Info, kind?: ConfigPlugin.Scope, trusted?: boolean) {
          const scope = kind ?? (yield* pluginScopeForSource(source))
          const scoped = NoCowboyConfig.scopeIndexing(next, scope)
          result = mergeConfigConcatArrays(result, scoped, trusted ?? scope === "global")
          return yield* mergePluginOrigins(source, scoped.plugin, scope)
        })

        for (const [key, value] of Object.entries(auth)) {
          if (value.type === "wellknown") {
            const url = key.replace(/\/+$/, "")
            const source = `${url}/.well-known/opencode`
            yield* Effect.gen(function* () {
              process.env[value.key] = value.token
              log.debug("fetching remote config", { url: `${url}/.well-known/opencode` })
              const response = yield* Effect.promise(() => fetch(`${url}/.well-known/opencode`))
              if (!response.ok) {
                throw new Error(`failed to fetch remote config from ${url}: ${response.status}`)
              }
              const wellknown = (yield* Effect.promise(() => response.json())) as {
                config?: Record<string, unknown>
                remote_config?: unknown
              }
              const remote = yield* Effect.promise(() =>
                substituteWellKnownRemoteConfig({
                  value: wellknown.remote_config,
                  dir: url,
                  source: `${url}/.well-known/opencode`,
                }),
              )
              const fetchedConfig = remote
                ? ((yield* Effect.promise(async () => {
                    log.debug("fetching remote config", { url: remote.url })
                    const response = await fetch(remote.url, { headers: remote.headers })
                    if (!response.ok)
                      throw new Error(`failed to fetch remote config from ${remote.url}: ${response.status}`)
                    const data = await response.json()
                    return isRecord(data) && isRecord(data.config) ? data.config : data
                  })) as Record<string, unknown>)
                : {}
              const remoteConfig = mergeConfig(wellknown.config ?? {}, fetchedConfig as Info)
              if (!remoteConfig.$schema) remoteConfig.$schema = "https://nocowboy.dev/config.json"
              const next = yield* loadConfig(JSON.stringify(remoteConfig), {
                dir: path.dirname(source),
                source,
              })
              yield* merge(source, next, "global")
              log.debug("loaded remote config from well-known", { url })
            }).pipe(
              Effect.catch((err: unknown) => {
                caughtWarning(warnings, source, err)
                log.warn("skipped remote config due to error", { url, err })
                return Effect.void
              }),
              Effect.catchDefect((err: unknown) => {
                caughtWarning(warnings, source, err)
                log.warn("skipped remote config due to error", { url, err })
                return Effect.void
              }),
            )
          }
        }

        const global = yield* getGlobal().pipe(
          Effect.catchDefect((err: unknown) => {
            caughtWarning(warnings, "global config", err)
            return Effect.succeed({} as Info)
          }),
        )

        yield* merge(Global.Path.config, global, "global")

        if (Flag.NOCOWBOY_CONFIG) {
          yield* merge(
            Flag.NOCOWBOY_CONFIG,
            // nocowboy_change - NOCOWBOY_CONFIG is an explicit user-provided path, trusted for {file:}/{env:}
            yield* loadFile(Flag.NOCOWBOY_CONFIG, true).pipe(
              Effect.catchDefect((err: unknown) => {
                caughtWarning(warnings, Flag.NOCOWBOY_CONFIG!, err)
                return Effect.succeed({} as Info)
              }),
            ),
            undefined, true,
          )
          log.debug("loaded custom config", { path: Flag.NOCOWBOY_CONFIG })
        }

        if (!Flag.NOCOWBOY_DISABLE_PROJECT_CONFIG) {
          for (const name of ["nocowboy", "nocowboy"] as const) {
            for (const file of yield* ConfigPaths.files(name, ctx.directory, ctx.project.worktree).pipe(Effect.orDie)) {
              yield* merge(
                file,
                // nocowboy_change - project config is untrusted: variable-bearing MCP headers dropped, {env:} rejected
                yield* loadFile(file, false, { root: projectRoot, source: file }, warnings).pipe(
                  Effect.catchDefect((err: unknown) => {
                    caughtWarning(warnings, file, err)
                    return Effect.succeed({} as Info)
                  }),
                ),
                "local",
              )
            }
          }
        }

        result.agent = result.agent || {}
        result.mode = result.mode || {}
        result.plugin = result.plugin || []

        const directories = yield* ConfigPaths.directories(ctx.directory, ctx.project.worktree)

        if (Flag.NOCOWBOY_CONFIG_DIR) {
          log.debug("loading config from NOCOWBOY_CONFIG_DIR", { path: Flag.NOCOWBOY_CONFIG_DIR })
        }

        const deps: Fiber.Fiber<void, never>[] = []

        for (const dir of unique(directories)) {
          // nocowboy_change start - trust {file:}/{env:} only for global-scoped or explicit config dirs,
          // never project ones; untrusted dirs confine {file:} reads to projectRoot (upstream b793bf788f)
          const dirScope = yield* pluginScopeForSource(dir)
          const dirTrusted = dir === Flag.NOCOWBOY_CONFIG_DIR || dirScope === "global"
          const dirFileScope = dirTrusted ? undefined : { root: projectRoot, source: dir }
          const dirSourceScope = dirTrusted ? undefined : { root: projectRoot, source: dir }
          // nocowboy_change end
          if (NoCowboyConfig.isConfigDir(dir, Flag.NOCOWBOY_CONFIG_DIR)) {
            for (const file of NoCowboyConfig.ALL_CONFIG_FILES) {
              const source = path.join(dir, file)
              log.debug(`loading config from ${source}`)
              // nocowboy_change - untrusted config dirs confine {file:} reads to projectRoot
              const fileScope = dirTrusted ? undefined : { root: projectRoot, source }
              yield* merge(
                source,
                yield* loadFile(source, dirTrusted, fileScope, dirTrusted ? undefined : warnings).pipe(
                  Effect.catchDefect((err: unknown) => {
                    caughtWarning(warnings, source, err)
                    return Effect.succeed({} as Info)
                  }),
                ),
                dirScope, // nocowboy_change
                dirTrusted, // nocowboy_change
              )
              result.agent ??= {}
              result.mode ??= {}
              result.plugin ??= []
            }
          }

          yield* ensureGitignore(dir).pipe(Effect.orDie)

          // nocowboy_change start - `@nocowboy/plugin` is a workspace package that is not
          // published to the registry yet, so this install answers 404 on every launch (once per
          // config dir) and every launch paid for the round trip again. Remember the failure per
          // version in the cache dir and skip retries until the version changes, which is also
          // when a published package would first become installable.
          const pluginVersion = InstallationLocal ? "latest" : InstallationVersion
          const pluginFailures = path.join(Global.Path.cache, "plugin-install-failed.json")
          const readPluginFailures = async (): Promise<Record<string, string>> => {
            try {
              return JSON.parse(await fsNode.readFile(pluginFailures, "utf8")) as Record<string, string>
            } catch {
              return {}
            }
          }

          const failed = yield* Effect.promise(readPluginFailures)
          if (failed[dir] !== pluginVersion) {
            const dep = yield* npmSvc
              .install(dir, {
                add: [
                  {
                    name: "@nocowboy/plugin",
                    version: InstallationLocal ? undefined : InstallationVersion,
                  },
                ],
              })
              .pipe(
                Effect.exit,
                Effect.tap((exit) =>
                  Effect.promise(async () => {
                    const state = await readPluginFailures()
                    if (Exit.isFailure(exit)) {
                      log.warn("background dependency install failed", { dir, error: String(exit.cause) })
                      state[dir] = pluginVersion
                    } else {
                      delete state[dir]
                    }
                    try {
                      await fsNode.mkdir(path.dirname(pluginFailures), { recursive: true })
                      await fsNode.writeFile(pluginFailures, JSON.stringify(state), "utf8")
                    } catch {
                      // Best-effort cache only; a failure here must never break config load.
                    }
                  }),
                ),
                Effect.asVoid,
                Effect.forkDetach,
              )
            deps.push(dep)
          }
          // nocowboy_change end

          // nocowboy_change start - thread config trust + project scopes into markdown loads
          result.command = mergeDeep(
            result.command ?? {},
            yield* Effect.promise(() => ConfigCommand.load(dir, warnings, dirTrusted, dirFileScope, dirSourceScope)),
          )
          result.agent = mergeDeep(
            result.agent ?? {},
            yield* Effect.promise(() => ConfigAgent.load(dir, warnings, dirTrusted, dirFileScope, dirSourceScope)),
          )
          result.agent = mergeDeep(
            result.agent ?? {},
            yield* Effect.promise(() => ConfigAgent.loadMode(dir, warnings, dirTrusted, dirFileScope, dirSourceScope)),
          )
          // nocowboy_change end
          // Auto-discovered plugins under `.opencode/plugin(s)` are already local files, so ConfigPlugin.load
          // returns normalized Specs and we only need to attach origin metadata here.
          const list = yield* Effect.promise(() => ConfigPlugin.load(dir))
          yield* mergePluginOrigins(dir, list)
        }

        if (process.env.NOCOWBOY_CONFIG_CONTENT) {
          const source = "NOCOWBOY_CONFIG_CONTENT"
          yield* merge(
            source,
            yield* loadConfig(
              process.env.NOCOWBOY_CONFIG_CONTENT,
              {
                dir: ctx.directory,
                source,
              },
              true, // nocowboy_change - user-provided content, trusted for {file:}/{env:}
            ).pipe(
              Effect.tap(() => Effect.sync(() => log.debug("loaded custom config from NOCOWBOY_CONFIG_CONTENT"))),
              Effect.catchDefect((err: unknown) => {
                caughtWarning(warnings, source, err)
                return Effect.succeed({} as Info)
              }),
            ),
            "local",
            true,
          )
        }

        const activeAccount = Option.getOrUndefined(
          yield* accountSvc.active().pipe(Effect.catch(() => Effect.succeed(Option.none()))),
        )
        if (activeAccount?.active_org_id) {
          const accountID = activeAccount.id
          const orgID = activeAccount.active_org_id
          const url = activeAccount.url
          yield* Effect.gen(function* () {
            const [configOpt, tokenOpt] = yield* Effect.all(
              [accountSvc.config(accountID, orgID), accountSvc.token(accountID)],
              { concurrency: 2 },
            )
            if (Option.isSome(tokenOpt)) {
              process.env["NOCOWBOY_CONSOLE_TOKEN"] = tokenOpt.value
              yield* env.set("KILO_CONSOLE_TOKEN", tokenOpt.value)
            }

            if (Option.isSome(configOpt)) {
              const source = `${url}/api/config`
              const next = yield* loadConfig(
                JSON.stringify(configOpt.value),
                {
                  dir: path.dirname(source),
                  source,
                },
                true, // nocowboy_change - console-managed org config is a trusted source
              )
              for (const providerID of Object.keys(next.provider ?? {})) {
                consoleManagedProviders.add(providerID)
              }
              yield* merge(source, next, "global")
            }
          }).pipe(
            Effect.withSpan("Config.loadActiveOrgConfig"),
            Effect.catch((err) => {
              log.debug("failed to fetch remote account config", {
                error: err instanceof Error ? err.message : String(err),
              })
              return Effect.void
            }),
          )
        }

        const managedDir = ConfigManaged.managedConfigDir()
        if (existsSync(managedDir)) {
          for (const file of NoCowboyConfig.ALL_CONFIG_FILES) {
            const source = path.join(managedDir, file)
            // nocowboy_change - MDM/enterprise-managed config is a trusted source
            yield* merge(source, yield* loadFile(source, true), "global")
          }
        }

        // macOS managed preferences (.mobileconfig deployed via MDM) override everything
        const managed = yield* Effect.promise(() => ConfigManaged.readManagedPreferences())
        if (managed) {
          yield* merge(
            managed.source,
            yield* loadConfig(
              managed.text,
              {
                dir: path.dirname(managed.source),
                source: managed.source,
              },
              true, // nocowboy_change - MDM-managed preferences are a trusted source
            ),
            "global",
          )
        }

        for (const [name, mode] of Object.entries(result.mode ?? {})) {
          result.agent = mergeDeep(result.agent ?? {}, {
            [name]: {
              ...mode,
              mode: "primary" as const,
            },
          })
        }

        if (Flag.NOCOWBOY_PERMISSION) {
          result.permission = mergeDeep(result.permission ?? {}, JSON.parse(Flag.NOCOWBOY_PERMISSION))
        }

        if (result.tools) {
          const perms: Record<string, ConfigPermission.Action> = {}
          for (const [tool, enabled] of Object.entries(result.tools)) {
            const action: ConfigPermission.Action = enabled ? "allow" : "deny"
            if (tool === "write" || tool === "edit" || tool === "patch") {
              perms.edit = action
              continue
            }
            perms[tool] = action
          }
          result.permission = mergeDeep(perms, result.permission ?? {})
        }

        if (!result.username) result.username = os.userInfo().username

        if (result.autoshare === true && !result.share) {
          result.share = "auto"
        }

        if (Flag.NOCOWBOY_DISABLE_AUTOCOMPACT) {
          result.compaction = { ...result.compaction, auto: false }
        }
        if (Flag.NOCOWBOY_DISABLE_PRUNE) {
          result.compaction = { ...result.compaction, prune: false }
        }
        // nocowboy_change - reject an incompatible context profile pair (deep without a token budget)
        const contextProfileError = validateContextProfile({
          profile: result.context_profile,
          budgetMaxTokens: result.budget?.max_tokens,
        })
        if (contextProfileError) {
          warnings.push({ path: "context_profile", message: contextProfileError })
        }
        NoCowboyDefaultPlugins.apply(result, { disabled: Flag.NOCOWBOY_DISABLE_DEFAULT_PLUGINS, log })

        return {
          config: result,
          directories,
          deps,
          warnings,
          consoleState: {
            consoleManagedProviders: Array.from(consoleManagedProviders),
            activeOrgName,
            switchableOrgCount: 0,
          },
        }
      },
      Effect.provideService(AppFileSystem.Service, fs),
    )

    const state = yield* InstanceState.make<State>(
      Effect.fn("Config.state")(function* (ctx) {
        return yield* loadInstanceState(ctx).pipe(Effect.orDie)
      }),
    )

    const get = Effect.fn("Config.get")(function* () {
      if (yield* refreshGlobal()) {
        yield* InstanceState.invalidate(state).pipe(Effect.catchCause(() => Effect.void))
      }
      return yield* InstanceState.use(state, (s) => s.config)
    })

    const directories = Effect.fn("Config.directories")(function* () {
      return yield* InstanceState.use(state, (s) => s.directories)
    })

    const getConsoleState = Effect.fn("Config.getConsoleState")(function* () {
      return yield* InstanceState.use(state, (s) => s.consoleState)
    })

    const waitForDependencies = Effect.fn("Config.waitForDependencies")(function* () {
      yield* InstanceState.useEffect(state, (s) =>
        Effect.forEach(s.deps, Fiber.join, { concurrency: "unbounded" }).pipe(Effect.asVoid),
      )
    })

    const update = Effect.fn("Config.update")(function* (config: Info) {
      const ctx = yield* InstanceState.context
      yield* NoCowboyConfig.updateProjectConfig({
        fs,
        directory: ctx.directory,
        worktree: ctx.worktree,
        config,
        read: readConfigFile,
        parse: (input, file) => ConfigParse.schema(Info, ConfigParse.jsonc(input, file), file),
        patch: (input, patch) => patchJsonc(input, patch),
        writable,
      })
      yield* InstanceState.invalidate(state)
      yield* Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: ctx.directory,
          payload: {
            type: Event.ConfigUpdated.type,
            properties: {},
          },
        }),
      )
    })

    const warnings = Effect.fn("Config.warnings")(function* () {
      return yield* InstanceState.use(state, (s) => s.warnings)
    })

    const invalidate = Effect.fn("Config.invalidate")(function* () {
      yield* invalidateGlobal
    })

    const updateGlobal = Effect.fn("Config.updateGlobal")(function* (config: Info, options?: { dispose?: boolean }) {
      const dispose = options?.dispose ?? true
      const file = globalConfigFile()
      const before = (yield* readConfigFile(file)) ?? "{}"
      const patch = writableGlobal(config)

      let next: Info
      let changed: boolean
      if (!file.endsWith(".jsonc")) {
        const existing = ConfigParse.schema(Info, ConfigParse.jsonc(before, file), file)
        const merged = NoCowboyConfig.mergeConfig(writable(existing), patch)
        const serialized = JSON.stringify(merged, null, 2)
        changed = serialized !== before
        if (changed) yield* fs.writeFileString(file, serialized).pipe(Effect.orDie)
        next = merged
      } else {
        const updated = patchJsonc(before, patch)
        next = ConfigParse.schema(Info, ConfigParse.jsonc(updated, file), file)
        changed = updated !== before
        if (changed) yield* fs.writeFileString(file, updated).pipe(Effect.orDie)
      }

      if (!dispose) {
        yield* invalidateGlobal
        yield* InstanceState.invalidate(state).pipe(Effect.catchCause(() => Effect.void))
        yield* Effect.sync(() =>
          GlobalBus.emit("event", {
            directory: "global",
            payload: {
              type: Event.ConfigUpdated.type,
              properties: {},
            },
          }),
        ).pipe(Effect.catchCause(() => Effect.void))
        return { info: next, changed }
      }

      if (changed) yield* invalidate()
      if (changed) {
        yield* InstanceState.invalidate(state).pipe(Effect.catchCause(() => Effect.void))
        yield* Effect.sync(() =>
          GlobalBus.emit("event", {
            directory: "global",
            payload: {
              type: Event.ConfigUpdated.type,
              properties: {},
            },
          }),
        ).pipe(Effect.catchCause(() => Effect.void))
      }
      return { info: next, changed }
    })

    return Service.of({
      get,
      getGlobal,
      getConsoleState,
      update,
      updateGlobal,
      invalidate,
      directories,
      waitForDependencies,
      warnings,
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(EffectFlock.defaultLayer),
  Layer.provide(AppFileSystem.defaultLayer),
  Layer.provide(Env.defaultLayer),
  Layer.provide(Auth.defaultLayer),
  Layer.provide(Account.defaultLayer),
  Layer.provide(Npm.defaultLayer),
)

export * as Config from "./config"
