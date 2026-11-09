/**
 * Pure model for the TUI Settings tab config editor.
 *
 * Every row on the Settings tab is a `SettingsField`: a stable key plus the
 * path it occupies in `Config.Info`. The view renders the fields and calls
 * `saveSettingsField`, which turns one edited value into the nested patch
 * handed to `sdk.client.config.update` — the same endpoint that persists the
 * project config file, so a change applies immediately and survives restart.
 *
 * Runtime status (indexing progress, MCP connection state, LSP servers) is
 * deliberately absent here: it is owned by the Info tab. Settings only carries
 * the enable/toggle keys that live in Config.Info.
 */

import type { I18n } from "@tui/context/i18n-catalog"
import { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import { NoCowboyModelWrite } from "@/nocowboy/config/model-write"

export type SettingsSection =
  | "providers"
  | "model"
  | "agent"
  | "permissions"
  | "compaction_budget"
  | "balance"
  | "tools"

export type SettingsFieldKind = "text" | "number" | "boolean" | "select" | "model" | "agent"

export type SettingsField = {
  /** Stable identifier used for selection/editing state. */
  key: string
  section: SettingsSection
  /** Key into the central translation catalog. */
  labelKey: I18n.Key
  /** Parameters for `{name}` placeholders in `labelKey`. */
  labelParams?: Record<string, string>
  /** Optional explanatory line shown while the row is focused. */
  descriptionKey?: I18n.Key
  /** Path into Config.Info. */
  path: readonly string[]
  kind: SettingsFieldKind
  /** Allowed values for `select`. */
  options?: readonly string[]
  /** Value used when the key is absent and the default is known to be `true`. */
  fallback?: boolean
  /** Render a `default` option that writes `null` (removes the key). */
  allowDefault?: boolean
  /**
   * Value written by the `default` option when the schema does not accept
   * `null` for the key (e.g. `context_profile`, whose default is "standard").
   */
  defaultValue?: string
  /**
   * `Config.Info` accepts `null` for this key, so an emptied input can remove
   * it. Non-nullable keys reject an empty input instead of sending an invalid
   * patch that the config endpoint would refuse.
   */
  nullable?: boolean
}

export const SECTION_ORDER: readonly SettingsSection[] = [
  "providers",
  "model",
  "agent",
  "permissions",
  "compaction_budget",
  "balance",
  "tools",
] as const

export const SECTION_TITLE_KEYS: Record<SettingsSection, I18n.Key> = {
  providers: "settings.section.providers",
  model: "settings.section.model",
  agent: "settings.section.agent",
  permissions: "settings.section.permissions",
  compaction_budget: "settings.section.compaction",
  balance: "settings.section.balance",
  tools: "settings.section.tools",
}

const PERMISSION_LABEL_KEYS: Record<string, { label: I18n.Key; description: I18n.Key }> = {
  bash: { label: "settings.permission.bash", description: "settings.permission.bashDesc" },
  edit: { label: "settings.permission.edit", description: "settings.permission.editDesc" },
  webfetch: { label: "settings.permission.webfetch", description: "settings.permission.webfetchDesc" },
  websearch: { label: "settings.permission.websearch", description: "settings.permission.websearchDesc" },
  task: { label: "settings.permission.task", description: "settings.permission.taskDesc" },
  external_directory: {
    label: "settings.permission.external_directory",
    description: "settings.permission.external_directoryDesc",
  },
}

/** Runtime status keys that must never appear as Settings fields. */
export const READ_ONLY_STATUS_PATHS: readonly (readonly string[])[] = [
  ["indexing", "state"],
  ["indexing", "status"],
  ["indexing", "message"],
  ["indexing", "percent"],
  ["mcp", "status"],
  ["lsp", "status"],
]

/**
 * Keys whose schema admits per-pattern rule maps write `permission.<key>.*`.
 * Scalar-only actions (`webfetch`, `websearch`) must write the value directly:
 * Config.Info rejects a pattern object for them.
 */
const PERMISSION_KEYS: readonly { key: string; wildcard: boolean }[] = [
  { key: "bash", wildcard: true },
  { key: "edit", wildcard: true },
  { key: "webfetch", wildcard: false },
  { key: "websearch", wildcard: false },
  { key: "task", wildcard: true },
  { key: "external_directory", wildcard: true },
]

const BASE_FIELDS: readonly SettingsField[] = [
  {
    key: "model",
    section: "model",
    labelKey: "settings.defaultModel",
    descriptionKey: "settings.defaultModelDesc",
    path: ["model"],
    kind: "model",
    nullable: true,
  },
  {
    key: "small_model",
    section: "model",
    labelKey: "settings.smallModel",
    descriptionKey: "settings.smallModelDesc",
    path: ["small_model"],
    kind: "model",
    nullable: true,
  },
  {
    key: "default_agent",
    section: "agent",
    labelKey: "settings.defaultAgent",
    descriptionKey: "settings.defaultAgentDesc",
    path: ["default_agent"],
    kind: "agent",
    nullable: true,
  },
  ...PERMISSION_KEYS.map(({ key, wildcard }): SettingsField => {
    const labels = PERMISSION_LABEL_KEYS[key]!
    return {
      key: `permission.${key}`,
      section: "permissions",
      labelKey: labels.label,
      descriptionKey: labels.description,
      // The wildcard pattern keeps custom per-pattern rules intact; writing a
      // scalar at `permission.<key>` would wipe them. Scalar-only actions write
      // the action itself.
      path: wildcard ? ["permission", key, "*"] : ["permission", key],
      kind: "select",
      options: ["allow", "ask", "deny"],
      allowDefault: true,
    }
  }),
  {
    key: "compaction.auto",
    section: "compaction_budget",
    labelKey: "settings.field.compactionAuto",
    descriptionKey: "settings.field.compactionAutoDesc",
    path: ["compaction", "auto"],
    kind: "boolean",
    fallback: true,
  },
  {
    key: "compaction.prune",
    section: "compaction_budget",
    labelKey: "settings.field.compactionPrune",
    descriptionKey: "settings.field.compactionPruneDesc",
    path: ["compaction", "prune"],
    kind: "boolean",
    fallback: true,
  },
  {
    key: "compaction.threshold_percent",
    section: "compaction_budget",
    labelKey: "settings.field.compactionThreshold",
    descriptionKey: "settings.field.compactionThresholdDesc",
    path: ["compaction", "threshold_percent"],
    kind: "number",
    nullable: true,
  },
  {
    key: "context_profile",
    section: "compaction_budget",
    labelKey: "settings.field.contextProfile",
    descriptionKey: "settings.field.contextProfileDesc",
    path: ["context_profile"],
    kind: "select",
    options: ["compact", "standard", "deep"],
    allowDefault: true,
    // `context_profile` is not nullable in Config.Info; its absent default is
    // "standard", so selecting `default` writes that value.
    defaultValue: "standard",
  },
  {
    key: "budget.max_cost_usd",
    section: "compaction_budget",
    labelKey: "settings.field.maxCost",
    descriptionKey: "settings.field.maxCostDesc",
    path: ["budget", "max_cost_usd"],
    kind: "number",
  },
  {
    key: "budget.max_tokens",
    section: "compaction_budget",
    labelKey: "settings.field.maxTokens",
    descriptionKey: "settings.field.maxTokensDesc",
    path: ["budget", "max_tokens"],
    kind: "number",
  },
  {
    key: "balance.auto_refresh",
    section: "balance",
    labelKey: "settings.field.balanceAuto",
    descriptionKey: "settings.field.balanceAutoDesc",
    path: ["balance", "auto_refresh"],
    kind: "boolean",
    fallback: true,
  },
  {
    key: "balance.refresh_minutes",
    section: "balance",
    labelKey: "settings.field.balanceMinutes",
    descriptionKey: "settings.field.balanceMinutesDesc",
    path: ["balance", "refresh_minutes"],
    kind: "number",
    nullable: true,
  },
  {
    key: "balance.warning_usd",
    section: "balance",
    labelKey: "settings.field.balanceWarning",
    descriptionKey: "settings.field.balanceWarningDesc",
    path: ["balance", "warning_usd"],
    kind: "number",
    nullable: true,
  },
  {
    key: "balance.error_usd",
    section: "balance",
    labelKey: "settings.field.balanceError",
    descriptionKey: "settings.field.balanceErrorDesc",
    path: ["balance", "error_usd"],
    kind: "number",
    nullable: true,
  },
  {
    key: "balance.hidden_providers",
    section: "balance",
    labelKey: "settings.field.balanceHidden",
    descriptionKey: "settings.field.balanceHiddenDesc",
    path: ["balance", "hidden_providers"],
    kind: "text",
    nullable: true,
  },
  {
    key: "tools.webfetch",
    section: "tools",
    labelKey: "settings.field.webfetch",
    descriptionKey: "settings.field.webfetchDesc",
    path: ["tools", "webfetch"],
    kind: "boolean",
    fallback: true,
  },
  {
    key: "tools.websearch",
    section: "tools",
    labelKey: "settings.field.websearch",
    descriptionKey: "settings.field.websearchDesc",
    path: ["tools", "websearch"],
    kind: "boolean",
    fallback: true,
  },
  {
    key: "tools.lsp",
    section: "tools",
    labelKey: "settings.field.lsp",
    descriptionKey: "settings.field.lspDesc",
    // `lsp` is a top-level key, not tools.lsp — the field key keeps the Tools
    // grouping while the path stays authoritative.
    path: ["lsp"],
    kind: "boolean",
    fallback: true,
  },
  {
    key: "tools.indexing",
    section: "tools",
    labelKey: "settings.field.indexing",
    descriptionKey: "settings.field.indexingDesc",
    path: ["indexing", "enabled"],
    kind: "boolean",
    fallback: false,
  },
  {
    key: "worktree.timeout_ms",
    section: "tools",
    labelKey: "settings.field.worktreeTimeout",
    descriptionKey: "settings.field.worktreeTimeoutDesc",
    path: ["worktree", "timeout_ms"],
    kind: "number",
    nullable: true,
  },
  {
    key: "worktree.stall_ms",
    section: "tools",
    labelKey: "settings.field.worktreeStall",
    descriptionKey: "settings.field.worktreeStallDesc",
    path: ["worktree", "stall_ms"],
    kind: "number",
    nullable: true,
  },
  {
    key: "feedback.verbosity",
    section: "tools",
    labelKey: "settings.field.feedbackVerbosity",
    descriptionKey: "settings.field.feedbackVerbosityDesc",
    path: ["feedback", "verbosity"],
    kind: "select",
    options: ["min", "normal", "verbose"],
    allowDefault: true,
    defaultValue: "normal",
  },
]

export type SettingsFieldsInput = {
  config: Record<string, unknown>
  agentNames?: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

export function readPath(source: unknown, path: readonly string[]): unknown {
  let current: unknown = source
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

/** Fields generated from the current config (per-agent models, MCP toggles). */
function dynamicFields(input: SettingsFieldsInput): SettingsField[] {
  const agentNames = new Set<string>([
    ...Object.keys(record(input.config.agent)),
    ...(input.agentNames ?? []),
  ])
  const agentFields = [...agentNames].map(
    (name): SettingsField => ({
      key: `agent.${name}.model`,
      section: "agent",
      labelKey: "settings.agentModel",
      labelParams: { agent: name },
      descriptionKey: "settings.agentModelDesc",
      path: ["agent", name, "model"],
      kind: "model",
      nullable: true,
    }),
  )
  const mcpFields = Object.keys(record(input.config.mcp)).map(
    (name): SettingsField => ({
      key: `mcp.${name}.enabled`,
      section: "tools",
      labelKey: "settings.field.mcp",
      labelParams: { server: name },
      descriptionKey: "settings.field.mcpDesc",
      path: ["mcp", name, "enabled"],
      kind: "boolean",
      fallback: true,
    }),
  )
  return [...agentFields, ...mcpFields]
}

export function settingsFields(input: SettingsFieldsInput): SettingsField[] {
  return [...BASE_FIELDS, ...dynamicFields(input)]
}

export type SettingsSectionGroup = {
  id: SettingsSection
  titleKey: I18n.Key
  fields: SettingsField[]
}

export function settingsSections(input: SettingsFieldsInput): SettingsSectionGroup[] {
  const fields = settingsFields(input)
  return SECTION_ORDER.map((id) => ({
    id,
    titleKey: SECTION_TITLE_KEYS[id],
    fields: fields.filter((field) => field.section === id),
  }))
}

/**
 * Current value for a field, resolved to what the view should display.
 *
 * Permission rules are stored either as one action (shorthand for the `*`
 * pattern) or as a pattern map. The field reads the wildcard action and never
 * flattens the map, so selecting an action from Settings only rewrites `*`.
 */
export function fieldValue(config: Record<string, unknown>, field: SettingsField): unknown {
  if (field.path[0] === "permission") {
    const permission = readPath(config, ["permission"])
    // Scalar shorthand applies to every permission key.
    if (typeof permission === "string") return permission
    const rule = readPath(config, ["permission", field.path[1]!])
    if (typeof rule === "string" || rule === null) return rule
    if (field.path[2] === "*" && isRecord(rule)) {
      const wildcard = rule["*"]
      return typeof wildcard === "string" || wildcard === null ? wildcard : null
    }
    return null
  }
  const value = readPath(config, field.path)
  if (field.kind === "boolean") {
    if (typeof value === "boolean") return value
    // A non-boolean value on a boolean key (e.g. `lsp` holding a server map)
    // means the feature is configured/enabled.
    if (value !== undefined) return true
    return field.fallback ?? false
  }
  return value
}

/**
 * Boolean keys can hold a richer config object (notably `lsp`). Rendering a
 * toggle for those would write `false` and destroy the server map, so the view
 * locks the row instead.
 */
export function isFieldLocked(field: SettingsField, value: unknown): boolean {
  return field.kind === "boolean" && isRecord(value)
}

function nested(path: readonly string[], value: unknown): Record<string, unknown> {
  let result: unknown = value
  for (let index = path.length - 1; index >= 0; index--) {
    result = { [path[index]!]: result }
  }
  return result as Record<string, unknown>
}

/** Value used by the TUI when a field is unset. */
export function formatFieldValue(field: SettingsField, value: unknown): string {
  if (field.kind === "boolean") return value === true ? "on" : "off"
  if (value === null || value === undefined || value === "") {
    if (field.allowDefault) return "default"
    return "not set"
  }
  return String(value)
}

/**
 * Model inheritance for a Settings row.
 *
 * - `model` is the project-wide default (`config.model`), so it has no parent.
 * - `small_model` is independent of the default; when unset the provider picks
 *   its own small model.
 * - `agent.<name>.model` overrides `config.model`; an empty value means the
 *   agent inherits the default.
 */
export type ModelAssignment = {
  /** Model written explicitly for this row, if any. */
  explicit?: string
  /** Model inherited by this row (agent model rows only). */
  inherited?: string
  /** Renderer hint: the row shows an inherited value instead of its own. */
  isInherited: boolean
}

export function modelAssignment(config: Record<string, unknown>, field: SettingsField): ModelAssignment {
  const explicit = fieldValue(config, field)
  const explicitModel = typeof explicit === "string" && explicit.trim() ? explicit.trim() : undefined

  if (field.kind !== "model") return { explicit: explicitModel, isInherited: false }
  if (field.path[0] !== "agent") return { explicit: explicitModel, isInherited: false }

  if (explicitModel) return { explicit: explicitModel, isInherited: false }
  const inheritedValue = config.model
  const inherited = typeof inheritedValue === "string" && inheritedValue.trim() ? inheritedValue.trim() : undefined
  return { inherited, isInherited: inherited !== undefined }
}

/** Shorten a label to `width` cells with an ellipsis; never splits a word mid-token. */
export function truncateLabel(text: string, width: number): string {
  if (width <= 0) return ""
  if (text.length <= width) return text
  if (width === 1) return "…"
  return text.slice(0, width - 1).trimEnd() + "…"
}

/** Width of the label column for a settings row at the current terminal width. */
export function labelColumnWidth(terminalWidth: number): number {
  const usable = Math.max(12, terminalWidth - 22)
  return Math.max(16, Math.min(26, Math.floor(usable * 0.55)))
}

/** Where a model selector writes its result. */
export type SettingsModelTarget =
  | { kind: "default" }
  | { kind: "small" }
  | { kind: "agent"; agent: string }

/** Config path that a selector writes. */
export function settingsModelTargetPath(target: SettingsModelTarget): readonly string[] {
  if (target.kind === "default") return ["model"]
  if (target.kind === "small") return ["small_model"]
  return ["agent", target.agent, "model"]
}

/** `provider/model` string currently configured for a selector target. */
export function settingsModelTargetValue(
  config: Record<string, unknown>,
  target: SettingsModelTarget,
): string | undefined {
  const value = readPath(config, settingsModelTargetPath(target))
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/** Nested config patch for a selector result (`null` clears the override). */
export function settingsModelTargetPatch(
  target: SettingsModelTarget,
  model: string | null,
): Record<string, unknown> {
  return nested(settingsModelTargetPath(target), model)
}

/**
 * Where a Settings row writes.
 *
 * Models are a user setting: every model row writes the global config, and a
 * project model override is an explicit, separate action. Every other row
 * keeps the project scope it has always had.
 */
export function settingsFieldScope(field: SettingsField): "global" | "project" {
  return field.kind === "model" ? "global" : "project"
}

/**
 * Effective model and its source for a model row.
 *
 * globalConfig is the global layer alone; the authority uses it only to
 * attribute the value, never to change it. A default-model row with no value
 * anywhere reports the single built-in default as source "default".
 */
export function settingsModelEffective(input: {
  field: SettingsField
  config: Record<string, unknown>
  globalConfig: Record<string, unknown>
}): NoCowboyModelAuthority.Resolution | undefined {
  const field = input.field
  if (field.kind !== "model") return undefined
  if (field.path[0] === "agent") {
    const agent = field.path[1]
    if (!agent) return undefined
    return NoCowboyModelAuthority.resolve({ agent, effective: input.config, global: input.globalConfig })
  }
  const resolved = NoCowboyModelAuthority.resolvePath({
    path: field.path,
    effective: input.config,
    global: input.globalConfig,
  })
  if (resolved) return resolved
  if (field.path[0] === "model") return { ...NoCowboyModelAuthority.DEFAULT_MODEL, source: "default" }
  return undefined
}

/**
 * Persist one model row through the single model write path.
 *
 * The Settings picker and the agent dialog both call this; the scope is part
 * of the API and is never defaulted.
 */
export async function saveSettingsModel(input: {
  client: NoCowboyModelWrite.Client
  target: SettingsModelTarget
  value: string | null
}): Promise<void> {
  const response = await NoCowboyModelWrite.write(input.client, { scope: "global" }, {
    set: settingsModelTargetPatch(input.target, input.value),
  })
  const failure = updateFailure(response)
  if (failure) throw new Error(failure)
}

export type ParsedSettingsInput =
  | { ok: true; value: string | number | boolean | null }
  | { ok: false; error: string }

export function parseSettingsInput(field: SettingsField, raw: string): ParsedSettingsInput {
  const trimmed = raw.trim()
  if (field.kind === "boolean") {
    if (["true", "on", "1", "yes"].includes(trimmed.toLowerCase())) return { ok: true, value: true }
    if (["false", "off", "0", "no"].includes(trimmed.toLowerCase())) return { ok: true, value: false }
    return { ok: false, error: "expected true or false" }
  }
  if (field.kind === "select") {
    if (trimmed === "" || (trimmed === "default" && field.allowDefault)) {
      // `defaultValue` keeps the patch valid for keys whose schema rejects null.
      return { ok: true, value: field.defaultValue ?? null }
    }
    if (!field.options?.includes(trimmed)) {
      return { ok: false, error: `expected one of ${(field.options ?? []).join(", ")}` }
    }
    return { ok: true, value: trimmed }
  }
  const clearable = field.nullable === true
  if (field.kind === "number") {
    if (trimmed === "") {
      if (clearable) return { ok: true, value: null }
      return { ok: false, error: "a value is required" }
    }
    const numeric = Number(trimmed)
    if (!Number.isFinite(numeric)) return { ok: false, error: "expected a number" }
    return { ok: true, value: numeric }
  }
  if (trimmed === "") {
    if (clearable) return { ok: true, value: null }
    return { ok: false, error: "a value is required" }
  }
  return { ok: true, value: trimmed }
}

/**
 * Nested patch for one field. `null` removes the key (jsonc modifier semantics),
 * which is how an emptied text/number row resets to the default.
 *
 * When the current config uses the permission shorthand (`"permission": "ask"`),
 * the patch carries that wildcard forward; otherwise writing one per-key rule
 * would silently drop the global default.
 */
export function fieldPatch(
  field: SettingsField,
  value: unknown,
  config?: Record<string, unknown>,
): Record<string, unknown> {
  let next: string | number | boolean | null
  if (field.kind === "boolean") next = value === true
  else if (field.kind === "number") next = value === null || value === undefined || value === "" ? null : Number(value)
  else if (field.kind === "select") next = value === null || value === undefined || value === "" ? null : String(value)
  else next = value === null || value === undefined || String(value).trim() === "" ? null : String(value).trim()

  const patch = nested(field.path, next)
  if (field.path[0] !== "permission" || !config) return patch
  const current = readPath(config, ["permission"])
  if (typeof current !== "string") return patch
  const permission = isRecord(patch.permission) ? patch.permission : {}
  return { permission: { "*": current, ...permission } }
}

function mergePatch(base: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...record(base) }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete result[key]
      continue
    }
    if (isRecord(value) && isRecord(result[key])) {
      result[key] = mergePatch(result[key], value)
      continue
    }
    result[key] = value
  }
  return result
}

/** Optimistic local config used for the immediate UI update. */
export function applySettingsPatch(
  config: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return mergePatch(config, patch)
}

export function applySettingsField(
  config: Record<string, unknown>,
  field: SettingsField,
  value: unknown,
): Record<string, unknown> {
  return applySettingsPatch(config, fieldPatch(field, value, config))
}

export type SettingsConfigUpdater = (input: {
  directory: string
  config: Record<string, unknown>
}) => unknown | Promise<unknown>

/**
 * The SDK client returns `{ error }` instead of throwing for a rejected
 * request. Turn that into a throw so the caller rolls back its optimistic
 * update and reports the failure.
 */
function updateFailure(result: unknown): string | undefined {
  if (!isRecord(result) || !("error" in result)) return undefined
  const error = result.error
  if (error === undefined || error === null || error === false) return undefined
  if (typeof error === "string") return error || "config update failed"
  if (isRecord(error)) {
    const data = isRecord(error.data) ? error.data : undefined
    const message = data?.message ?? error.message
    if (typeof message === "string" && message) return message
  }
  return "config update failed"
}

export type SettingsSaveInput = {
  field: SettingsField
  value: string | number | boolean | null
  directory: string
  update: SettingsConfigUpdater
  /** Current config, used to preserve compatible shorthand values. */
  config?: Record<string, unknown>
}

/**
 * Persist one non-model field through `config.update` and return the patch
 * that was sent. The server writes the project config file and emits
 * `global.config.updated`, so the value applies immediately and survives a
 * restart. Model rows are refused on purpose: they are global and go through
 * saveSettingsModel(), the one model write path.
 */
export async function saveSettingsField(input: SettingsSaveInput): Promise<Record<string, unknown>> {
  if (settingsFieldScope(input.field) !== "project") {
    throw new NoCowboyModelWrite.ScopeError("model settings are global; use saveSettingsModel()")
  }
  const patch = fieldPatch(input.field, input.value, input.config)
  const result = await input.update({ directory: input.directory, config: patch })
  const failure = updateFailure(result)
  if (failure) throw new Error(failure)
  return patch
}
