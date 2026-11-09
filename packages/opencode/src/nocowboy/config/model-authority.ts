/**
 * The one authority for model selection.
 *
 * Before this module, the effective model was a merge of four layers with no
 * way to tell them apart: global config, project config, the UI model state
 * (model.json), and per-agent hardcoded fallbacks scattered across
 * nocowboy/agent/index.ts. That made the TUI settings unable to answer the
 * only question that matters — where did this model come from? — and let a
 * stale UI preference silently override configuration.
 *
 * The rules this module encodes:
 *
 * - One place for defaults. DEFAULTS is the only table that may name a model
 *   by itself. Agents, the provider default, and the TUI all read it; none of
 *   them keep their own copy.
 * - Precedence is project > global > default, per key. Model state (the
 *   model.json file under the state directory) is UI state (recent, favorite,
 *   variant) and never participates.
 * - Every resolution reports its source. There is no anonymous value: a
 *   caller always learns whether it got a project override, a global setting,
 *   or the built-in default.
 * - Zero-config is explicit. With nothing configured the resolver returns the
 *   single DEFAULT_MODEL with source "default"; it never picks a random
 *   available model.
 *
 * The module is dependency-free on purpose: the provider layer, the agent
 * layer, the server handlers and the TUI all import it, so it must not import
 * any of them back.
 *
 * Authority for docs/features/config-single-source-of-truth.md and for the
 * audit-model-policy ticket (docs/backlog/working/1.27.0/): audit model
 * selection reads this module, never a private copy of the rules.
 */

export namespace NoCowboyModelAuthority {
  /** Where an effective model came from. */
  export const SOURCES = ["project", "global", "default"] as const
  export type Source = (typeof SOURCES)[number]

  export type Ref = { readonly providerID: string; readonly modelID: string }
  export type Resolution = Ref & { readonly source: Source }

  /**
   * The single table of built-in defaults, keyed by agent name.
   *
   * A value here is only used when neither the project nor the global config
   * names a model for that agent (or a top-level model). It is reported as
   * source "default", never silently substituted for a user choice.
   */
  const DEFAULT_TABLE = {
    auto: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
    worker: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
    nocowboy: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
    reviewer: { providerID: "moonshotai", modelID: "kimi-k3" },
    architect: { providerID: "deepseek", modelID: "deepseek-v4-pro" },
    planner: { providerID: "deepseek", modelID: "deepseek-v4-pro" },
  } as const satisfies Record<string, Ref>

  export const DEFAULTS: Readonly<Record<string, Ref>> = Object.freeze(DEFAULT_TABLE)

  /** Agent whose default doubles as the top-level zero-config default. */
  export const DEFAULT_AGENT = "auto"

  /** The one explicit default used when no config names a model at all. */
  export const DEFAULT_MODEL: Ref = DEFAULT_TABLE.auto

  /** Top-level config keys that select a model. */
  export const TOP_LEVEL_MODEL_KEYS = ["model", "small_model", "subagent_model"] as const

  /** Agent-level config keys that select a model (relative to agent.<name>). */
  export const AGENT_MODEL_KEYS = ["model", "fallback_model"] as const

  /** Config path of an agent model override. */
  export function agentPath(agent: string): readonly string[] {
    return ["agent", agent, "model"]
  }

  /** Parse provider/model. Model IDs may contain slashes. */
  export function parse(value: string | null | undefined): Ref | undefined {
    if (typeof value !== "string") return undefined
    const trimmed = value.trim()
    const index = trimmed.indexOf("/")
    if (index <= 0 || index === trimmed.length - 1) return undefined
    return {
      providerID: trimmed.slice(0, index),
      modelID: trimmed.slice(index + 1),
    }
  }

  /** Format a model reference back to the canonical provider/model string. */
  export function format(ref: Ref): string {
    return ref.providerID + "/" + ref.modelID
  }

  /** True when a config path names a model value (the keys that are global-only). */
  export function isModelKey(parts: readonly string[]): boolean {
    if (parts.length === 1) return (TOP_LEVEL_MODEL_KEYS as readonly string[]).includes(parts[0] ?? "")
    if (parts.length === 3 && parts[0] === "agent") {
      return (AGENT_MODEL_KEYS as readonly string[]).includes(parts[2] ?? "")
    }
    return false
  }

  /**
   * Every model path in a config patch (used to refuse implicit project
   * overrides). A null value counts: unsetting a model is a model write too.
   */
  export function modelPathsIn(value: unknown, path: readonly string[] = [], out: string[][] = []): string[][] {
    if (!isRecord(value)) return out
    for (const [key, item] of Object.entries(value)) {
      const next = [...path, key]
      if (isModelKey(next)) {
        out.push(next)
        continue
      }
      modelPathsIn(item, next, out)
    }
    return out
  }

  /**
   * Source of an effective value for one config path.
   *
   * A project value that equals the global value at the same path is
   * reported as global: the merge cannot distinguish an intentional duplicate
   * from the inherited value, and the effective model is the same either way.
   */
  export function source(input: {
    path: readonly string[]
    effective: unknown
    global: unknown
  }): Source {
    const effectiveValue = read(input.effective, input.path)
    if (effectiveValue === undefined) return "default"
    const globalValue = read(input.global, input.path)
    if (globalValue !== undefined && globalValue === effectiveValue) return "global"
    return "project"
  }

  /** The built-in default for an agent (or the single default when unnamed). */
  export function defaultFor(agent?: string): Ref {
    return (agent && DEFAULTS[agent]) || DEFAULT_MODEL
  }

  /** Resolve one config path (model, small_model, agent.<name>.model) with its source. */
  export function resolvePath(input: {
    path: readonly string[]
    effective: unknown
    global: unknown
  }): Resolution | undefined {
    const ref = parse(read(input.effective, input.path))
    if (!ref) return undefined
    return { ...ref, source: source({ path: input.path, effective: input.effective, global: input.global }) }
  }

  /**
   * Resolve the effective model and its source.
   *
   * Precedence, per key: project config value > global config value >
   * built-in default. effective is the merged config the runtime already
   * loaded; global is the global layer alone, used only to attribute the
   * source.
   */
  export function resolve(input: { agent?: string; effective: unknown; global: unknown }): Resolution {
    if (input.agent) {
      const own = resolvePath({
        path: agentPath(input.agent),
        effective: input.effective,
        global: input.global,
      })
      if (own) return own
    }

    const top = resolvePath({ path: ["model"], effective: input.effective, global: input.global })
    if (top) return top

    return { ...defaultFor(input.agent), source: "default" }
  }

  function read(value: unknown, path: readonly string[]): string | undefined {
    let current = value
    for (const key of path) {
      if (!isRecord(current)) return undefined
      current = current[key]
    }
    return typeof current === "string" && current.trim() ? current.trim() : undefined
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }
}
