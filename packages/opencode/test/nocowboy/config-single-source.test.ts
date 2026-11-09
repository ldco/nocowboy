import { describe, expect, test } from "bun:test"
import { NoCowboyModelAuthority } from "../../src/nocowboy/config/model-authority"
import { NoCowboyModelWrite } from "../../src/nocowboy/config/model-write"
import {
  saveSettingsField,
  saveSettingsModel,
  settingsFieldScope,
  settingsModelEffective,
  settingsFields,
} from "../../src/nocowboy/cli/cmd/tui/component/settings-config-model"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Project overrides global, per key — the merge Config performs at load. */
function effective(project: Record<string, unknown>, global: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...global }
  for (const [key, value] of Object.entries(project)) {
    if (value === null) {
      delete out[key]
      continue
    }
    const current = out[key]
    out[key] = isRecord(value) && isRecord(current) ? effective(current, value) : value
  }
  return out
}

function field(key: string) {
  const fields = settingsFields({ config: {}, agentNames: ["worker", "reviewer", "auto"] })
  const found = fields.find((item) => item.key === key)
  if (!found) throw new Error("missing field " + key)
  return found
}

describe("model authority", () => {
  test("parses and formats provider/model, keeping slashes in the model id", () => {
    expect(NoCowboyModelAuthority.format({ providerID: "openrouter", modelID: "qwen/qwen3.8-flash" })).toBe(
      "openrouter/qwen/qwen3.8-flash",
    )
    expect(NoCowboyModelAuthority.parse("openrouter/qwen/qwen3.8-flash")).toEqual({
      providerID: "openrouter",
      modelID: "qwen/qwen3.8-flash",
    })
    expect(NoCowboyModelAuthority.parse("deepseek/deepseek-flash")).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
    })
  })

  test("rejects values that are not provider/model", () => {
    expect(NoCowboyModelAuthority.parse("")).toBeUndefined()
    expect(NoCowboyModelAuthority.parse("deepseek")).toBeUndefined()
    expect(NoCowboyModelAuthority.parse("/deepseek-flash")).toBeUndefined()
    expect(NoCowboyModelAuthority.parse("deepseek/")).toBeUndefined()
    expect(NoCowboyModelAuthority.parse(undefined)).toBeUndefined()
  })

  test("zero-config resolves to the one explicit default, never to a random model", () => {
    const resolved = NoCowboyModelAuthority.resolve({ effective: {}, global: {} })
    expect(resolved).toEqual({ ...NoCowboyModelAuthority.DEFAULT_MODEL, source: "default" })
    expect(NoCowboyModelAuthority.resolve({ agent: "reviewer", effective: {}, global: {} })).toEqual({
      ...NoCowboyModelAuthority.DEFAULTS["reviewer"],
      source: "default",
    })
  })

  test("the defaults table is the only built-in table and it is frozen", () => {
    expect(Object.isFrozen(NoCowboyModelAuthority.DEFAULTS)).toBe(true)
    expect(NoCowboyModelAuthority.DEFAULT_MODEL).toEqual(NoCowboyModelAuthority.DEFAULTS["auto"])
    for (const value of Object.values(NoCowboyModelAuthority.DEFAULTS)) {
      expect(value.providerID).toBeTruthy()
      expect(value.modelID).toBeTruthy()
    }
  })

  test("precedence is agent model > top-level model > default", () => {
    const global = {
      agent: { worker: { model: "deepseek/deepseek-v4-pro" } },
      model: "deepseek/deepseek-flash",
    }
    expect(NoCowboyModelAuthority.resolve({ agent: "worker", effective: global, global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-v4-pro",
      source: "global",
    })
    expect(NoCowboyModelAuthority.resolve({ agent: "planner", effective: global, global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      source: "global",
    })
    expect(NoCowboyModelAuthority.resolve({ agent: "architect", effective: {}, global: {} })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-v4-pro",
      source: "default",
    })
  })

  test("reports project as the source when the project layer overrides", () => {
    const global = { model: "deepseek/deepseek-flash" }
    const project = { agent: { worker: { model: "openrouter/qwen/qwen3.8-flash" } } }
    const merged = effective(project, global)
    expect(NoCowboyModelAuthority.resolve({ agent: "worker", effective: merged, global })).toEqual({
      providerID: "openrouter",
      modelID: "qwen/qwen3.8-flash",
      source: "project",
    })
    // The same value at the same path in both layers cannot be told apart after
    // the merge; the effective model is identical either way, so it reports as
    // global rather than as a project override.
    const duplicated = { agent: { worker: { model: "deepseek/deepseek-flash" } } }
    expect(
      NoCowboyModelAuthority.resolve({
        agent: "worker",
        effective: effective(duplicated, duplicated),
        global: duplicated,
      }).source,
    ).toBe("global")
  })

  test("resolvePath attributes top-level and small_model keys", () => {
    const global = { model: "deepseek/deepseek-flash", small_model: "deepseek/deepseek-v4-mini" }
    expect(NoCowboyModelAuthority.resolvePath({ path: ["model"], effective: global, global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      source: "global",
    })
    expect(NoCowboyModelAuthority.resolvePath({ path: ["small_model"], effective: global, global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-v4-mini",
      source: "global",
    })
    expect(NoCowboyModelAuthority.resolvePath({ path: ["small_model"], effective: {}, global: {} })).toBeUndefined()
  })

  test("every model key is recognised, including fallback and subagent models", () => {
    expect(NoCowboyModelAuthority.isModelKey(["model"])).toBe(true)
    expect(NoCowboyModelAuthority.isModelKey(["small_model"])).toBe(true)
    expect(NoCowboyModelAuthority.isModelKey(["subagent_model"])).toBe(true)
    expect(NoCowboyModelAuthority.isModelKey(["agent", "worker", "model"])).toBe(true)
    expect(NoCowboyModelAuthority.isModelKey(["agent", "reviewer", "fallback_model"])).toBe(true)
    expect(NoCowboyModelAuthority.isModelKey(["permission", "bash"])).toBe(false)
    expect(NoCowboyModelAuthority.isModelKey(["agent", "worker", "mode"])).toBe(false)
  })

  test("modelPathsIn collects nested model writes and ignores the rest", () => {
    expect(
      NoCowboyModelAuthority.modelPathsIn({
        model: "a/b",
        small_model: "c/d",
        agent: { worker: { model: "e/f", fallback_model: "g/h", mode: "all" } },
        permission: { bash: "ask" },
      }),
    ).toEqual([["model"], ["small_model"], ["agent", "worker", "model"], ["agent", "worker", "fallback_model"]])
    expect(NoCowboyModelAuthority.modelPathsIn({ permission: { bash: "ask" } })).toEqual([])
  })
})

describe("model write path", () => {
  test("global writes carry an explicit global scope", () => {
    expect(NoCowboyModelWrite.payload({ scope: "global" }, { set: { model: "deepseek/deepseek-flash" } })).toEqual({
      scope: "global",
      set: { model: "deepseek/deepseek-flash" },
    })
  })

  test("a project model write needs the explicit override marker", () => {
    expect(NoCowboyModelWrite.payload({ scope: "project", override: true }, { set: { model: "a/b" } })).toEqual({
      scope: "project-override",
      set: { model: "a/b" },
    })
    expect(NoCowboyModelWrite.normalize("project-override")).toEqual({ scope: "project", override: true })
    expect(NoCowboyModelWrite.normalize("global")).toEqual({ scope: "global", override: false })
    expect(NoCowboyModelWrite.normalize("project")).toEqual({ scope: "project", override: false })
    expect(() => NoCowboyModelWrite.normalize(undefined)).toThrow(NoCowboyModelWrite.ScopeError)
    expect(() => NoCowboyModelWrite.normalize("elsewhere")).toThrow(NoCowboyModelWrite.ScopeError)
  })

  test("project writes of model keys are refused unless they are an override", () => {
    const patch = {
      agent: { worker: { model: "deepseek/deepseek-flash" } },
      small_model: "deepseek/deepseek-flash",
    }
    expect(NoCowboyModelWrite.problem({ scope: "project", patch })).toContain("model keys are global by default")
    expect(NoCowboyModelWrite.problem({ scope: "project-override", patch })).toBeUndefined()
    expect(NoCowboyModelWrite.problem({ scope: "global", patch })).toBeUndefined()
    // A patch without model keys is untouched: permissions stay per project.
    expect(NoCowboyModelWrite.problem({ scope: "project", patch: { permission: { bash: "ask" } } })).toBeUndefined()
    expect(() => NoCowboyModelWrite.validate({ scope: "project", patch })).toThrow(NoCowboyModelWrite.ScopeError)
  })

  test("write() is the only sender and never defaults the scope", async () => {
    const calls: unknown[] = []
    const client = {
      config: {
        overlayUpdate: async (payload: unknown) => {
          calls.push(payload)
          return { data: {} }
        },
      },
    }
    await NoCowboyModelWrite.write(client, { scope: "global" }, { set: { model: "deepseek/deepseek-flash" } })
    await NoCowboyModelWrite.write(client, { scope: "project", override: true }, { set: { model: "a/b" } })
    expect(calls).toEqual([
      { scope: "global", set: { model: "deepseek/deepseek-flash" } },
      { scope: "project-override", set: { model: "a/b" } },
    ])
  })

  test("target() reports the global file the server resolved", async () => {
    const client = {
      config: {
        overlayUpdate: async () => ({ data: {} }),
        overlay: async () => ({ data: { targets: { global: "/home/user/.config/nocowboy/nocowboy.jsonc" } } }),
      },
    }
    expect(await NoCowboyModelWrite.target(client)).toBe("/home/user/.config/nocowboy/nocowboy.jsonc")
    expect(await NoCowboyModelWrite.target({ config: { overlayUpdate: async () => ({ data: {} }) } })).toBeUndefined()
  })
})

describe("settings model rows", () => {
  test("model rows write the global config, every other row stays project", () => {
    expect(settingsFieldScope(field("model"))).toBe("global")
    expect(settingsFieldScope(field("small_model"))).toBe("global")
    expect(settingsFieldScope(field("agent.worker.model"))).toBe("global")
    expect(settingsFieldScope(field("permission.bash"))).toBe("project")
    expect(settingsFieldScope(field("compaction.auto"))).toBe("project")
  })

  test("model rows show the effective model and its source", () => {
    const global = { model: "deepseek/deepseek-flash", agent: { reviewer: { model: "moonshotai/kimi-k3" } } }
    const project = { agent: { worker: { model: "openrouter/qwen/qwen3.8-flash" } } }
    const config = effective(project, global)
    expect(settingsModelEffective({ field: field("model"), config, globalConfig: global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      source: "global",
    })
    expect(settingsModelEffective({ field: field("agent.worker.model"), config, globalConfig: global })).toEqual({
      providerID: "openrouter",
      modelID: "qwen/qwen3.8-flash",
      source: "project",
    })
    expect(settingsModelEffective({ field: field("agent.reviewer.model"), config, globalConfig: global })).toEqual({
      providerID: "moonshotai",
      modelID: "kimi-k3",
      source: "global",
    })
    // An agent with no model of its own inherits the top-level model.
    expect(settingsModelEffective({ field: field("agent.auto.model"), config, globalConfig: global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      source: "global",
    })
    // small_model unset means the provider picks it; it is not a model default.
    expect(settingsModelEffective({ field: field("small_model"), config: {}, globalConfig: {} })).toBeUndefined()
    expect(settingsModelEffective({ field: field("permission.bash"), config, globalConfig: global })).toBeUndefined()
  })

  test("a zero-config Settings row shows the explicit default", () => {
    expect(settingsModelEffective({ field: field("model"), config: {}, globalConfig: {} })).toEqual({
      ...NoCowboyModelAuthority.DEFAULT_MODEL,
      source: "default",
    })
  })

  test("the project Settings save path refuses model rows", async () => {
    await expect(
      saveSettingsField({
        field: field("model"),
        value: "deepseek/deepseek-flash",
        directory: "/tmp",
        update: async () => ({}),
      }),
    ).rejects.toThrow(NoCowboyModelWrite.ScopeError)
    await expect(
      saveSettingsField({
        field: field("agent.worker.model"),
        value: "deepseek/deepseek-flash",
        directory: "/tmp",
        update: async () => ({}),
      }),
    ).rejects.toThrow(NoCowboyModelWrite.ScopeError)
  })

  test("saveSettingsModel writes the global config through the overlay API", async () => {
    const calls: unknown[] = []
    const client = {
      config: {
        overlayUpdate: async (payload: unknown) => {
          calls.push(payload)
          return { data: {} }
        },
      },
    }
    await saveSettingsModel({ client, target: { kind: "default" }, value: "deepseek/deepseek-flash" })
    await saveSettingsModel({ client, target: { kind: "agent", agent: "worker" }, value: "deepseek/deepseek-flash" })
    await saveSettingsModel({ client, target: { kind: "small" }, value: null })
    expect(calls).toEqual([
      { scope: "global", set: { model: "deepseek/deepseek-flash" } },
      { scope: "global", set: { agent: { worker: { model: "deepseek/deepseek-flash" } } } },
      { scope: "global", set: { small_model: null } },
    ])
  })

  test("a rejected write surfaces as an error instead of a silent success", async () => {
    const client = { config: { overlayUpdate: async () => ({ error: { data: { message: "config write failed" } } }) } }
    await expect(saveSettingsModel({ client, target: { kind: "default" }, value: "a/b" })).rejects.toThrow(
      "config write failed",
    )
  })
})

describe("write, read, resolve", () => {
  test("a Settings write to the global layer is what resolve() reports", () => {
    const global: Record<string, unknown> = {}
    const written = NoCowboyModelWrite.payload({ scope: "global" }, { set: { model: "deepseek/deepseek-v4-pro" } })
    const nextGlobal = effective(written.set as Record<string, unknown>, global)
    const config = effective({}, nextGlobal)
    expect(NoCowboyModelAuthority.resolve({ agent: "worker", effective: config, global: nextGlobal })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-v4-pro",
      source: "global",
    })
  })

  test("a project override is visible as project and disappears when unset", () => {
    const base = NoCowboyModelWrite.payload({ scope: "global" }, { set: { model: "deepseek/deepseek-flash" } })
    const global = effective(base.set as Record<string, unknown>, {})
    const override = NoCowboyModelWrite.payload(
      { scope: "project", override: true },
      { set: { model: "openrouter/qwen/qwen3.8-flash" } },
    )
    expect(override.scope).toBe("project-override")
    const project = effective(override.set as Record<string, unknown>, {})
    const config = effective(project, global)
    expect(NoCowboyModelAuthority.resolve({ agent: "auto", effective: config, global })).toEqual({
      providerID: "openrouter",
      modelID: "qwen/qwen3.8-flash",
      source: "project",
    })

    // Unsetting the project key returns the effective model to the global one.
    const unset = effective({ model: null }, project)
    const afterUnset = effective(unset, global)
    expect(NoCowboyModelAuthority.resolve({ agent: "auto", effective: afterUnset, global })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      source: "global",
    })
  })

  test("the UI model state is not a resolution layer", () => {
    const config = { model: "deepseek/deepseek-flash" }
    const state = { recent: [{ providerID: "openai", modelID: "gpt-5" }], favorite: [], variant: {} }
    // Recent/favorite/variant live in model.json. They are UI state and never
    // reach the resolver, which reads only configured model paths.
    const polluted = { ...config, modelState: state }
    expect(NoCowboyModelAuthority.resolve({ agent: "worker", effective: polluted, global: config })).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      source: "global",
    })
  })
})
