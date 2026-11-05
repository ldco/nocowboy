import path from "path"
import { pathToFileURL } from "url"
import { existsSync } from "fs"
import { Effect, Schema } from "effect"
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser"
import { mergeDeep } from "remeda"
import * as Log from "@nocowboy/core/util/log"
import { Global } from "@nocowboy/core/global"
import { NamedError } from "@nocowboy/core/util/error"
import type { AppFileSystem } from "@nocowboy/core/filesystem"
import { Bus } from "@/bus"
import { isRecord } from "@/util/record"
import { ConfigError } from "../../config/error"
import type { Config } from "../../config/config"
import type { ConfigAgent } from "../../config/agent"
import { ModesMigrator } from "../modes-migrator"
import { fetchOrganizationModes } from "@nocowboy/gateway"
import { RulesMigrator } from "../rules-migrator"
import { WorkflowsMigrator } from "../workflows-migrator"
import { McpMigrator } from "../mcp-migrator"
import { IgnoreMigrator } from "../ignore-migrator"

export namespace NoCowboyConfig {
  const log = Log.create({ service: "nocowboy.config" })

  // ── Config schema extensions ─────────────────────────────────────────

  /** Schema for AI-generated commit message configuration. */
  export const CommitMessageSchema = Schema.optional(
    Schema.Struct({
      prompt: Schema.optional(Schema.String).annotate({
        description:
          "Custom system prompt for AI commit message generation. When set, replaces the default conventional commits prompt entirely.",
      }),
    }),
  ).annotate({ description: "Configuration for AI-generated commit messages" })

  // ── Config file constants ────────────────────────────────────────────

  /** Kilo-specific config file names (highest-to-lowest precedence within kilo). */
  export const NOCOWBOY_CONFIG_FILES = ["nocowboy.jsonc", "nocowboy.json"] as const

  /** All config file names in precedence order (kilo + opencode). */
  export const ALL_CONFIG_FILES = ["nocowboy.jsonc", "nocowboy.json", "opencode.jsonc", "opencode.json"] as const

  /** Directory suffixes that Kilo recognizes in addition to .opencode. */
  export const NOCOWBOY_DIR_SUFFIXES = [".nocowboy"] as const

  /** All config directory suffixes Kilo can update, including upstream .opencode. */
  export const ALL_CONFIG_DIR_SUFFIXES = [".nocowboy", ".opencode"] as const

  /** Path patterns for resolving kilo agent names from file paths. */
  export const AGENT_PATTERNS = ["/.nocowboy/agent/", "/.nocowboy/agents/"] as const

  /** Path patterns for resolving kilo command names from file paths. */
  export const COMMAND_PATTERNS = ["/.nocowboy/command/", "/.nocowboy/commands/"] as const

  /**
   * Choose the project config file that Config.update should patch.
   *
   * This mirrors the Kilo project-config load chain: prefer existing config files
   * in ancestor config directories, then existing root config files, and create
   * `.nocowboy/nocowboy.jsonc` when no project config exists yet.
   */
  export const projectConfigUpdateTarget = Effect.fn("KilocodeConfig.projectConfigUpdateTarget")(function* (input: {
    fs: AppFileSystem.Interface
    directory: string
    worktree?: string
  }) {
    const dirs = yield* input.fs
      .up({ targets: [...ALL_CONFIG_DIR_SUFFIXES], start: input.directory, stop: input.worktree })
      .pipe(Effect.orDie)
    const roots = yield* input.fs
      .up({ targets: [...ALL_CONFIG_FILES], start: input.directory, stop: input.worktree })
      .pipe(Effect.orDie)
    // Prefer project-root config files (nocowboy.jsonc etc.) over ancestor config-dir
    // files (.nocowboy/nocowboy.jsonc etc.).  Otherwise a parent .opencode/opencode.jsonc
    // wins and local config keys (like lsp) can never be toggled from the TUI.
    const files = [...roots, ...dirs.flatMap((dir) => ALL_CONFIG_FILES.map((file) => path.join(dir, file)))]
    return files.find((file) => existsSync(file)) ?? path.join(input.directory, ".nocowboy", "nocowboy.jsonc")
  })

  export const updateProjectConfig = Effect.fn("KilocodeConfig.updateProjectConfig")(function* (input: {
    fs: AppFileSystem.Interface
    directory: string
    worktree?: string
    config: Config.Info
    read: (file: string) => Effect.Effect<string | undefined>
    parse: (input: string, file: string) => Config.Info
    patch: (input: string, config: Config.Info) => string
    writable: (config: Config.Info) => Config.Info
  }) {
    const file = yield* projectConfigUpdateTarget(input)
    const source = yield* input.read(file)
    const before = source ?? "{}"
    const patch = input.writable(input.config)

    if (file.endsWith(".jsonc")) {
      if (source === undefined && Object.keys(mergeConfig({}, patch)).length === 0) return
      const updated = input.patch(before, patch)
      yield* input.fs.writeWithDirs(file, updated).pipe(Effect.orDie)
      return
    }

    const existing = input.parse(before, file)
    const merged = mergeConfig(input.writable(existing), patch)
    if (source === undefined && Object.keys(merged).length === 0) return
    yield* input.fs.writeWithDirs(file, JSON.stringify(merged, null, 2)).pipe(Effect.orDie)
  })

  export function scopeIndexing(info: Config.Info, scope: "global" | "local"): Config.Info {
    if (scope !== "global") return info
    return stripGlobalIndexing(info)
  }

  export function retireIndexingFlag(info: Record<string, unknown>, source: string) {
    if (!isRecord(info.experimental) || !("semantic_indexing" in info.experimental)) return info
    const experimental = { ...info.experimental }
    delete experimental.semantic_indexing
    log.warn("ignored retired experimental.semantic_indexing config; use indexing.enabled instead", { path: source })
    return { ...info, experimental }
  }

  /**
   * Vectors moved from LanceDB to SQLite. Existing configs may still name the
   * retired backend or carry an `indexing.lancedb` block; both are rewritten to
   * the SQLite store instead of failing schema validation. The first boot with
   * the new store detects the orphaned LanceDB directory and logs a clean-reindex
   * notice (see `nocowboy/vector-store-migration.ts`).
   */
  export function retireLanceDBConfig(info: Record<string, unknown>, source: string) {
    if (!isRecord(info.indexing)) return info
    const indexing = { ...info.indexing }
    let changed = false
    if (indexing.vectorStore === "lancedb") {
      indexing.vectorStore = "sqlite"
      changed = true
    }
    if ("lancedb" in indexing) {
      delete indexing.lancedb
      changed = true
    }
    if (!changed) return info
    log.warn("retired LanceDB indexing config; vectors are now stored in SQLite", { path: source })
    return { ...info, indexing }
  }

  function stripGlobalIndexing(info: Config.Info): Config.Info {
    // Indexing provider/storage settings can be global, but enablement is exposed separately from project enablement.
    if (info.indexing?.enabled === undefined) return info
    const indexing = Object.fromEntries(Object.entries(info.indexing).filter(([key]) => key !== "enabled"))
    if (Object.keys(indexing).length > 0) return { ...info, indexing }
    const copy = { ...info }
    delete copy.indexing
    return copy
  }

  // ── Warning helpers ──────────────────────────────────────────────────

  /** Convert known config-loading error types into a Warning.  Returns undefined for unknown errors. */
  export function toWarning(err: unknown): Config.Warning | undefined {
    if (ConfigError.JsonError.isInstance(err))
      return {
        path: err.data.path,
        message: `Config file at ${err.data.path} is not valid JSON(C)`,
        detail: err.data.message || undefined,
      }
    if (ConfigError.InvalidError.isInstance(err)) {
      const text = err.data.issues ? formatIssues(err.data.issues) : err.data.message
      return {
        path: err.data.path,
        message: text
          ? `Configuration is invalid at ${err.data.path}: ${text}`
          : `Configuration is invalid at ${err.data.path}`,
      }
    }
    return undefined
  }

  type Issue = { readonly message: string; readonly path: readonly string[]; readonly [key: string]: unknown }

  /** Format schema issues into a human-readable string. */
  export function formatIssues(issues: readonly Issue[]) {
    return issues
      .map((issue) => {
        const loc = issue.path.map(String).join(".")
        if (!loc) return issue.message
        return `${loc}: ${issue.message}`
      })
      .join("\n")
  }

  /** Handle an invalid agent/command config: log, publish session error, collect warning. */
  export async function handleInvalid(
    kind: "agent" | "command",
    item: string,
    issues: readonly Issue[],
    cause: Error,
    warnings?: Config.Warning[],
  ) {
    const text = formatIssues(issues)
    const message = text ? `Config file at ${item} is invalid: ${text}` : `Config file at ${item} is invalid`
    const err = new ConfigError.InvalidError({ path: item, issues }, { cause })
    if (warnings) warnings.push({ path: item, message, detail: text || undefined })
    try {
      const [{ Session }, { capture }] = await Promise.all([import("@/session/session"), import("@/nocowboy/instance")])
      const ctx = capture()
      if (ctx) Bus.publish(ctx, Session.Event.Error, { error: new NamedError.Unknown({ message }).toObject() })
    } catch (e) {
      log.warn("could not publish session error", { message, err: e })
    }
    if (kind === "command") {
      log.error("failed to load command", { command: item, err, message })
      return
    }
    log.error("failed to load agent", { agent: item, err, message })
  }

  /**
   * Try running a callback. If it throws a known config error, convert to a
   * warning and push it into the array. Unknown errors are re-thrown.
   */
  export function caught(warnings: Config.Warning[], source: string, err: unknown) {
    const w = toWarning(err)
    if (w) {
      warnings.push(w)
      log.warn("skipped config due to error", { source, err })
      return
    }
    throw err
  }

  // ── Legacy config loading ────────────────────────────────────────────

  type MergeFn = (target: Config.Info, source: Config.Info) => Config.Info

  /**
   * Load all Kilocode legacy configs (modes, workflows, rules, MCP, ignore).
   * These have the lowest precedence in the config chain.
   */
  export async function loadLegacyConfigs(input: {
    projectDir: string
    merge: MergeFn
  }): Promise<{ config: Config.Info; warnings: Config.Warning[] }> {
    const warnings: Config.Warning[] = []
    let result: Config.Info = {}

    // Load Kilocode custom modes
    try {
      const migration = await ModesMigrator.migrate({ projectDir: input.projectDir })
      if (Object.keys(migration.agents).length > 0) {
        result = input.merge(result, { agent: migration.agents })
        log.debug("loaded nocowboy custom modes", {
          count: Object.keys(migration.agents).length,
          modes: Object.keys(migration.agents),
        })
      }
      for (const skipped of migration.skipped) {
        log.debug("skipped nocowboy mode", { slug: skipped.slug, reason: skipped.reason })
      }
    } catch (err) {
      log.warn("failed to load nocowboy modes", { error: err })
    }

    // Load Kilocode workflows as commands
    try {
      const migration = await WorkflowsMigrator.migrate({ projectDir: input.projectDir })
      if (Object.keys(migration.commands).length > 0) {
        result = input.merge(result, { command: migration.commands })
        log.debug("loaded nocowboy workflows as commands", {
          count: Object.keys(migration.commands).length,
          commands: Object.keys(migration.commands),
        })
      }
    } catch (err) {
      log.warn("failed to load nocowboy workflows", { error: err })
    }

    // Load Kilocode rules
    try {
      const migration = await RulesMigrator.migrate({ projectDir: input.projectDir })
      if (migration.instructions.length > 0) {
        result = input.merge(result, { instructions: migration.instructions })
        log.debug("loaded nocowboy rules", {
          count: migration.instructions.length,
          files: migration.instructions,
        })
      }
      for (const warning of migration.warnings) {
        log.debug("nocowboy rules warning", { warning })
      }
    } catch (err) {
      log.warn("failed to load nocowboy rules", { error: err })
    }

    // Load Kilocode MCP servers (skip global VSCode extension paths unless running in an editor)
    const skipGlobal = process.env["NOCOWBOY_PLATFORM"] !== "vscode"
    const mcp = await McpMigrator.loadMcpConfig(input.projectDir, skipGlobal)
    if (Object.keys(mcp).length > 0) {
      result = input.merge(result, { mcp })
    }

    // Load .kilocodeignore patterns
    try {
      const permission = await IgnoreMigrator.loadIgnoreConfig(input.projectDir)
      if (Object.keys(permission).length > 0) {
        result = input.merge(result, { permission })
        log.debug("loaded nocowboy ignore patterns", {
          hasRead: !!(permission as Record<string, unknown>).read,
          hasEdit: !!(permission as Record<string, unknown>).edit,
        })
      }
    } catch (err) {
      log.warn("failed to load nocowboy ignore patterns", { error: err })
    }

    return { config: result, warnings }
  }

  // ── Organization modes ───────────────────────────────────────────────

  /**
   * Load organization custom modes from the Kilo Cloud API.
   * Returns empty agents + warnings if the user is not authenticated.
   */
  export async function loadOrganizationModes(
    auth: Record<string, unknown>,
  ): Promise<{ agents: Record<string, ConfigAgent.Info>; warnings: Config.Warning[] }> {
    const warnings: Config.Warning[] = []
    try {
      const cred = auth["kilo"] as { type?: string; access?: string; accountId?: string } | undefined
      if (cred?.type === "oauth" && cred.access && cred.accountId) {
        const modes = await fetchOrganizationModes(cred.access, cred.accountId)
        if (modes && modes.length > 0) {
          const agents = ModesMigrator.convertOrganizationModes(modes)
          log.debug("loaded organization custom modes", {
            count: modes.length,
            modes: modes.map((m) => m.id),
          })
          return { agents, warnings }
        }
      }
    } catch (err) {
      log.warn("failed to load organization custom modes", { error: err })
    }
    return { agents: {}, warnings }
  }

  // ── Bash permission migration ────────────────────────────────────────

  const GLOBAL_CONFIG_FILES = ["config.json", "nocowboy.json", "nocowboy.jsonc", "opencode.json", "opencode.jsonc"]

  /**
   * Migrate bash permission for existing users before config is consumed.
   *
   * Existing users (those with at least one global config file or the legacy TOML
   * config) who have no explicit `permission.bash` setting get `bash: "allow"`
   * written to their highest-precedence config file. This preserves their current
   * behavior now that the new default is `bash: "ask"`.
   */
  export async function migrateBashPermission() {
    const files = GLOBAL_CONFIG_FILES.map((f) => path.join(Global.Path.config, f))
    const legacy = path.join(Global.Path.config, "config")
    const existing = files.filter((f) => existsSync(f))
    const hasLegacy = existsSync(legacy)

    // no global config → new user, they'll get the new bash:ask default
    if (existing.length === 0 && !hasLegacy) return

    const configs: Array<{ file: string; data: Record<string, unknown> }> = []
    // check if any config file already has an explicit bash permission
    for (const file of existing) {
      const text = await Bun.file(file)
        .text()
        .catch(() => "")
      const data = parseJsonc(text) ?? {}
      configs.push({ file, data })
      if (typeof data.permission === "string" || (isRecord(data.permission) && data.permission.bash)) return
    }

    // A schema-only file is generated for editor completion. It does not mean
    // the user predates the bash permission default.
    if (!hasLegacy && configs.every((item) => Object.keys(item.data).every((key) => key === "$schema"))) return

    // also check legacy TOML config for bash permission
    if (hasLegacy) {
      const toml = await import(pathToFileURL(legacy).href, { with: { type: "toml" } }).catch(() => undefined)
      if (toml?.default?.permission?.bash) return
    }

    // existing user without bash permission → write bash:allow to highest-precedence file
    const target = existing.length > 0 ? existing[existing.length - 1] : path.join(Global.Path.config, "config.json")
    const text = await Bun.file(target)
      .text()
      .catch(() => "{}")

    if (target.endsWith(".jsonc")) {
      const edits = modify(text, ["permission", "bash"], "allow", {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      })
      await Bun.write(target, applyEdits(text, edits))
      log.info("migrated bash permission to allow for existing user", { path: target })
      return
    }

    const data = parseJsonc(text) ?? {}
    const merged = { ...data, permission: { ...data.permission, bash: "allow" } }
    await Bun.write(target, JSON.stringify(merged, null, 2))
    log.info("migrated bash permission to allow for existing user", { path: target })
  }

  // ── Daemon config removal migration ──────────────────────────────────

  /**
   * Strip the obsolete `daemon` key from existing global configs in place.
   *
   * The shared background daemon was removed in 1.18.0, taking the `daemon`
   * config key (introduced in 1.17.x) with it. The strict config schema now
   * rejects unknown top-level keys, so a config that still carries `daemon`
   * would fail startup with "Unrecognized key: daemon". Remove it before the
   * config is validated so existing users keep working.
   */
  export async function migrateRemoveDaemonConfig() {
    const files = GLOBAL_CONFIG_FILES.map((f) => path.join(Global.Path.config, f))
    for (const file of files) {
      if (!existsSync(file)) continue
      const text = await Bun.file(file)
        .text()
        .catch(() => "")
      if (!text) continue
      const data = parseJsonc(text)
      if (!isRecord(data) || !("daemon" in data)) continue

      if (file.endsWith(".jsonc")) {
        const edits = modify(text, ["daemon"], undefined, {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        })
        await Bun.write(file, applyEdits(text, edits))
      } else {
        delete data.daemon
        await Bun.write(file, JSON.stringify(data, null, 2))
      }
      log.info("removed obsolete daemon config key", { path: file })
    }
  }

  // ── Config merge utilities ───────────────────────────────────────────

  /** Recursively remove null values and drop objects left empty after removal. */
  export function stripNulls(obj: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
      if (value === null) continue
      if (isRecord(value)) {
        const stripped = stripNulls(value)
        if (Object.keys(stripped).length > 0) result[key] = stripped
      } else {
        result[key] = value
      }
    }
    return result
  }

  /**
   * Merge a patch into an existing config:
   * 1. Normalize permission scalars → objects when the patch has an object
   *    (e.g. existing `"bash": "ask"` + patch `"bash": { "npm *": "allow" }`
   *    → promotes existing to `"bash": { "*": "ask" }` so mergeDeep works)
   * 2. Deep-merge
   * 3. Strip null delete sentinels
   */
  export function mergeConfig(existing: Config.Info, patch: Config.Info): Config.Info {
    const e = { ...existing } as Record<string, unknown>
    const p = patch as Record<string, unknown>

    // Normalize permission scalars before merge
    const existingPerm = e.permission
    const patchPerm = p.permission
    if (isRecord(existingPerm) && isRecord(patchPerm)) {
      const cloned = { ...existingPerm }
      for (const [key, value] of Object.entries(patchPerm)) {
        const existing = cloned[key]
        if (typeof existing === "string" && isRecord(value)) {
          cloned[key] = { "*": existing }
        }
      }
      e.permission = cloned
    }

    return stripNulls(mergeDeep(e, p) as Record<string, unknown>) as Config.Info
  }

  // ── Directory check helper ───────────────────────────────────────────

  /** Check whether a directory path should be treated as a config directory (for loading config files). */
  export function isConfigDir(dir: string, flagDir?: string): boolean {
    return dir.endsWith(".nocowboy") || dir.endsWith(".opencode") || dir === flagDir
  }
}
