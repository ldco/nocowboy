import { describe, expect, test } from "bun:test"
import path from "path"
import { Effect, Layer, Option, Schema } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { EffectFlock } from "@nocowboy/core/util/effect-flock"
import { Npm } from "@nocowboy/core/npm"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Config } from "../../src/config/config"
import { Auth } from "../../src/auth"
import { Account } from "../../src/account/account"
import { Env } from "../../src/env"
import { Filesystem } from "../../src/util/filesystem"
import { provideTestInstance, tmpdir } from "../fixture/fixture"
import {
  READ_ONLY_STATUS_PATHS,
  applySettingsField,
  applySettingsPatch,
  fieldPatch,
  fieldValue,
  formatFieldValue,
  isFieldLocked,
  labelColumnWidth,
  modelAssignment,
  parseSettingsInput,
  saveSettingsField,
  settingsFields,
  settingsModelTargetPatch,
  settingsModelTargetValue,
  settingsSections,
  truncateLabel,
  type SettingsField,
} from "@/nocowboy/cli/cmd/tui/component/settings-config-model"

const CONFIG = {
  model: "anthropic/claude-sonnet-4",
  small_model: "anthropic/claude-haiku",
  default_agent: "build",
  agent: {
    build: { model: "anthropic/claude-sonnet-4" },
    review: { model: "openai/gpt-5" },
  },
  permission: {
    bash: { "*": "ask", "git status": "allow" },
    edit: "allow",
    webfetch: null,
  },
  compaction: { auto: true, prune: false, threshold_percent: 80 },
  budget: { max_cost_usd: 3, max_tokens: 120_000 },
  context_profile: "standard",
  tools: { webfetch: false, websearch: true },
  lsp: false,
  indexing: { enabled: true },
  mcp: {
    github: { type: "remote", url: "https://example.test/mcp", enabled: true },
    docs: { enabled: false },
  },
} as const

const fields = settingsFields({ config: CONFIG, agentNames: ["build", "review", "plan"] })

function field(key: string): SettingsField {
  const found = fields.find((item) => item.key === key)
  if (!found) throw new Error(`missing field ${key}`)
  return found
}

function exampleValue(item: SettingsField): string | number | boolean {
  if (item.kind === "boolean") return true
  if (item.kind === "number") return 1
  if (item.kind === "select") return item.options![0]!
  return "provider/model"
}

describe("settings field model", () => {
  test("covers every configurable key required by the Settings editor", () => {
    const keys = fields.map((item) => item.key)
    for (const key of [
      "model",
      "small_model",
      "default_agent",
      "compaction.auto",
      "compaction.prune",
      "compaction.threshold_percent",
      "context_profile",
      "budget.max_cost_usd",
      "budget.max_tokens",
      "tools.webfetch",
      "tools.websearch",
      "tools.lsp",
      "tools.indexing",
    ]) {
      expect(keys).toContain(key)
    }
    expect(keys).toContain("agent.build.model")
    expect(keys).toContain("agent.plan.model")
    expect(keys).toContain("mcp.github.enabled")
    expect(keys.filter((key) => key.startsWith("permission."))).toEqual([
      "permission.bash",
      "permission.edit",
      "permission.webfetch",
      "permission.websearch",
      "permission.task",
      "permission.external_directory",
    ])
    expect(field("permission.bash").labelKey).toBe("settings.permission.bash")
    expect(field("permission.bash").descriptionKey).toBe("settings.permission.bashDesc")
    expect(field("model").kind).toBe("model")
    expect(field("default_agent").kind).toBe("agent")
  })

  test("reads values from Config.Info keys (key -> get mapping)", () => {
    expect(fieldValue(CONFIG, field("model"))).toBe("anthropic/claude-sonnet-4")
    expect(fieldValue(CONFIG, field("compaction.auto"))).toBe(true)
    expect(fieldValue(CONFIG, field("compaction.prune"))).toBe(false)
    expect(fieldValue(CONFIG, field("context_profile"))).toBe("standard")
    expect(fieldValue(CONFIG, field("budget.max_tokens"))).toBe(120_000)
    expect(fieldValue(CONFIG, field("tools.webfetch"))).toBe(false)
    expect(fieldValue(CONFIG, field("tools.lsp"))).toBe(false)
    expect(fieldValue(CONFIG, field("tools.indexing"))).toBe(true)
    expect(fieldValue(CONFIG, field("agent.plan.model"))).toBeUndefined()
    expect(fieldValue(CONFIG, field("mcp.github.enabled"))).toBe(true)
    expect(fieldValue(CONFIG, field("mcp.docs.enabled"))).toBe(false)
  })

  test("a richer boolean key (lsp server map) reads as enabled and is locked, not wiped", () => {
    const lspMap = { lsp: { tsserver: { disabled: false } } }
    expect(fieldValue(lspMap, field("tools.lsp"))).toBe(true)
    expect(isFieldLocked(field("tools.lsp"), lspMap.lsp)).toBe(true)
    expect(isFieldLocked(field("tools.lsp"), true)).toBe(false)
    expect(isFieldLocked(field("tools.webfetch"), true)).toBe(false)
  })

  test("missing booleans use the module default instead of misreporting state", () => {
    expect(fieldValue({}, field("tools.lsp"))).toBe(true)
    expect(fieldValue({}, field("tools.webfetch"))).toBe(true)
    expect(fieldValue({}, field("tools.indexing"))).toBe(false)
    expect(fieldValue({}, field("mcp.docs.enabled"))).toBe(true)
  })

  test("permission reads the wildcard action without flattening pattern rules", () => {
    expect(fieldValue(CONFIG, field("permission.bash"))).toBe("ask")
    expect(fieldValue(CONFIG, field("permission.edit"))).toBe("allow")
    expect(fieldValue(CONFIG, field("permission.webfetch"))).toBeNull()
    expect(fieldValue({ permission: { bash: { "git push": "deny" } } }, field("permission.bash"))).toBeNull()
  })

  test("writes nested Config.Info patches (key -> set mapping)", () => {
    expect(fieldPatch(field("model"), "openai/gpt-5")).toEqual({ model: "openai/gpt-5" })
    expect(fieldPatch(field("model"), null)).toEqual({ model: null })
    expect(fieldPatch(field("compaction.auto"), false)).toEqual({ compaction: { auto: false } })
    expect(fieldPatch(field("budget.max_tokens"), 64_000)).toEqual({ budget: { max_tokens: 64_000 } })
    expect(fieldPatch(field("context_profile"), "deep")).toEqual({ context_profile: "deep" })
    expect(fieldPatch(field("tools.lsp"), false)).toEqual({ lsp: false })
    expect(fieldPatch(field("tools.indexing"), true)).toEqual({ indexing: { enabled: true } })
    expect(fieldPatch(field("agent.build.model"), "anthropic/claude-opus")).toEqual({
      agent: { build: { model: "anthropic/claude-opus" } },
    })
    expect(fieldPatch(field("mcp.github.enabled"), false)).toEqual({ mcp: { github: { enabled: false } } })
  })

  test("permission writes only the wildcard pattern; scalar-only actions stay scalar", () => {
    expect(fieldPatch(field("permission.bash"), "deny")).toEqual({ permission: { bash: { "*": "deny" } } })
    expect(fieldPatch(field("permission.bash"), null)).toEqual({ permission: { bash: { "*": null } } })
    expect(fieldPatch(field("permission.webfetch"), "deny")).toEqual({ permission: { webfetch: "deny" } })
    expect(fieldPatch(field("permission.webfetch"), null)).toEqual({ permission: { webfetch: null } })
  })

  test("permission shorthand is carried forward when editing one key", () => {
    const shorthand = { permission: "allow" }
    expect(fieldValue(shorthand, field("permission.bash"))).toBe("allow")
    expect(fieldPatch(field("permission.bash"), "deny", shorthand)).toEqual({
      permission: { "*": "allow", bash: { "*": "deny" } },
    })
    expect(fieldPatch(field("permission.webfetch"), "deny", shorthand)).toEqual({
      permission: { "*": "allow", webfetch: "deny" },
    })
  })

  test("every generated patch is valid Config.Info", () => {
    for (const item of fields) {
      const patch = fieldPatch(item, exampleValue(item))
      expect(() => Schema.decodeUnknownSync(Config.Info)(patch)).not.toThrow()
    }
  })

  test("groups fields into the required hierarchy: providers, defaults, agents, then the rest", () => {
    const sections = settingsSections({ config: CONFIG, agentNames: ["plan"] })
    expect(sections.map((section) => section.id)).toEqual([
      "providers",
      "model",
      "agent",
      "permissions",
      "compaction_budget",
      "balance",
      "tools",
    ])
    expect(sections.map((section) => section.titleKey)).toEqual([
      "settings.section.providers",
      "settings.section.model",
      "settings.section.agent",
      "settings.section.permissions",
      "settings.section.compaction",
      "settings.section.balance",
      "settings.section.tools",
    ])
    expect(sections.find((section) => section.id === "providers")!.fields).toEqual([])
    expect(sections.find((section) => section.id === "model")!.fields.map((item) => item.key)).toEqual([
      "model",
      "small_model",
    ])
    expect(sections.find((section) => section.id === "model")!.fields.every((item) => item.kind === "model")).toBe(true)
    expect(sections.find((section) => section.id === "tools")!.fields.map((item) => item.key)).toContain(
      "tools.indexing",
    )
    expect(sections.find((section) => section.id === "agent")!.fields.map((item) => item.key)).toContain(
      "agent.plan.model",
    )
  })

  test("global defaults and agent overrides expose their inheritance", () => {
    expect(modelAssignment(CONFIG, field("model"))).toEqual({
      explicit: "anthropic/claude-sonnet-4",
      isInherited: false,
    })
    const inherited = modelAssignment(CONFIG, field("agent.plan.model"))
    expect(inherited).toEqual({ inherited: "anthropic/claude-sonnet-4", isInherited: true })
    const explicit = modelAssignment(CONFIG, field("agent.build.model"))
    expect(explicit).toEqual({ explicit: "anthropic/claude-sonnet-4", isInherited: false })
    // A global change must not become an agent override.
    expect(settingsModelTargetPatch({ kind: "agent", agent: "plan" }, null)).toEqual({
      agent: { plan: { model: null } },
    })
    expect(settingsModelTargetValue(CONFIG, { kind: "agent", agent: "build" })).toBe("anthropic/claude-sonnet-4")

    // Changing the global default must not rewrite an explicit agent model.
    const changed = applySettingsPatch(CONFIG, settingsModelTargetPatch({ kind: "default" }, "google/gemini"))
    expect(changed.model).toBe("google/gemini")
    expect((changed.agent as Record<string, Record<string, string>>).build!.model).toBe("anthropic/claude-sonnet-4")
    expect((changed.agent as Record<string, Record<string, string>>).review!.model).toBe("openai/gpt-5")

    // A row without an explicit override resolves against the current global
    // default, so an inherited agent follows a default change instead of freezing
    // the value that happened to be set when the row was created.
    expect(modelAssignment(changed, field("agent.plan.model"))).toEqual({
      inherited: "google/gemini",
      isInherited: true,
    })
  })

  test("model selector targets write only their own path", () => {
    expect(settingsModelTargetPatch({ kind: "default" }, "openai/gpt-5")).toEqual({ model: "openai/gpt-5" })
    expect(settingsModelTargetPatch({ kind: "small" }, "openai/gpt-5-mini")).toEqual({
      small_model: "openai/gpt-5-mini",
    })
    expect(settingsModelTargetValue({ model: "a/b" }, { kind: "default" })).toBe("a/b")
    expect(settingsModelTargetValue({}, { kind: "default" })).toBeUndefined()
  })

  test("labels are truncated to the column instead of wrapping into the value", () => {
    expect(truncateLabel("Shell commands", 20)).toBe("Shell commands")
    expect(truncateLabel("External directories", 10)).toBe("External…")
    expect(truncateLabel("x", 0)).toBe("")
    expect(labelColumnWidth(42)).toBeGreaterThanOrEqual(14)
    expect(labelColumnWidth(42)).toBeLessThanOrEqual(26)
    expect(labelColumnWidth(120)).toBe(26)
  })

  test("settings fields never carry runtime status keys (Info owns them)", () => {
    for (const item of fields) {
      expect(item.key).not.toMatch(/status|state|message|connected|progress/i)
      for (const statusPath of READ_ONLY_STATUS_PATHS) {
        expect(item.path.join(".")).not.toBe(statusPath.join("."))
      }
    }
    // Settings carries only the enable toggles, never the status.
    expect(field("tools.indexing").path).toEqual(["indexing", "enabled"])
    expect(field("mcp.github.enabled").path).toEqual(["mcp", "github", "enabled"])
    expect(fields.some((item) => item.key === "indexing.status")).toBe(false)
  })

  test("save calls config.update with the right patch and directory", async () => {
    const calls: { directory: string; config: Record<string, unknown> }[] = []
    const patch = await saveSettingsField({
      field: field("compaction.auto"),
      value: false,
      directory: "/tmp/project",
      update: (input) => {
        calls.push(input)
      },
    })
    expect(calls).toEqual([{ directory: "/tmp/project", config: { compaction: { auto: false } } }])
    expect(patch).toEqual({ compaction: { auto: false } })
  })

  test("save keeps the permission shorthand when it is the pre-edit config", async () => {
    const calls: { directory: string; config: Record<string, unknown> }[] = []
    await saveSettingsField({
      field: field("permission.bash"),
      value: "deny",
      directory: "/tmp/project",
      config: { permission: "allow" },
      update: (input) => {
        calls.push(input)
      },
    })
    // The HTTP payload carries the wildcard so the server's jsonc patch replaces
    // the scalar `permission` node instead of dropping the global default.
    expect(calls).toEqual([
      { directory: "/tmp/project", config: { permission: { "*": "allow", bash: { "*": "deny" } } } },
    ])
  })

  test("a rejected config.update throws so the caller can roll back", async () => {
    await expect(
      saveSettingsField({
        field: field("budget.max_tokens"),
        value: 5,
        directory: "/tmp/project",
        update: () => ({ error: { data: { message: "invalid config" } } }),
      }),
    ).rejects.toThrow("invalid config")

    // A successful SDK result (data, no error) does not throw.
    await expect(
      saveSettingsField({
        field: field("budget.max_tokens"),
        value: 5,
        directory: "/tmp/project",
        update: () => ({ data: { budget: { max_tokens: 5 } } }),
      }),
    ).resolves.toEqual({ budget: { max_tokens: 5 } })
  })

  test("a model row is refused by the project save path", async () => {
    await expect(
      saveSettingsField({
        field: field("model"),
        value: "openai/gpt-5",
        directory: "/tmp/project",
        update: () => ({ data: {} }),
      }),
    ).rejects.toThrow("model settings are global")
  })

  test("optimistic local apply mirrors patch semantics and never mutates the source", () => {
    const updated = applySettingsField(CONFIG, field("compaction.auto"), false)
    expect((updated.compaction as Record<string, unknown>).auto).toBe(false)
    expect((updated.compaction as Record<string, unknown>).prune).toBe(false)
    expect(CONFIG.compaction.auto).toBe(true)

    const cleared = applySettingsField(CONFIG, field("model"), null)
    expect("model" in cleared).toBe(false)

    const permission = applySettingsField(CONFIG, field("permission.bash"), "deny")
    expect(permission.permission).toEqual({
      bash: { "*": "deny", "git status": "allow" },
      edit: "allow",
      webfetch: null,
    })
  })

  test("parses inline input for text, number, boolean and select", () => {
    expect(parseSettingsInput(field("model"), "  openai/gpt-5 ")).toEqual({ ok: true, value: "openai/gpt-5" })
    expect(parseSettingsInput(field("model"), "   ")).toEqual({ ok: true, value: null })
    expect(parseSettingsInput(field("budget.max_cost_usd"), "1.5")).toEqual({ ok: true, value: 1.5 })
    expect(parseSettingsInput(field("compaction.threshold_percent"), "")).toEqual({ ok: true, value: null })
    expect(parseSettingsInput(field("budget.max_cost_usd"), "")).toEqual({
      ok: false,
      error: "a value is required",
    })
    expect(parseSettingsInput(field("budget.max_cost_usd"), "cheap")).toEqual({ ok: false, error: "expected a number" })
    expect(parseSettingsInput(field("tools.lsp"), "off")).toEqual({ ok: true, value: false })
    expect(parseSettingsInput(field("tools.lsp"), "maybe")).toEqual({ ok: false, error: "expected true or false" })
    expect(parseSettingsInput(field("context_profile"), "deep")).toEqual({ ok: true, value: "deep" })
    // `context_profile` rejects null in Config.Info, so `default` writes its default.
    expect(parseSettingsInput(field("context_profile"), "default")).toEqual({ ok: true, value: "standard" })
    expect(parseSettingsInput(field("context_profile"), "wide")).toEqual({
      ok: false,
      error: "expected one of compact, standard, deep",
    })
  })

  test("clearing a key is only offered when Config.Info accepts null", () => {
    for (const item of fields) {
      if (item.kind === "boolean") continue
      const cleared = parseSettingsInput(item, item.kind === "select" ? "default" : "")
      const patch = cleared.ok ? fieldPatch(item, cleared.value) : undefined
      if (!cleared.ok) {
        // The editor refuses the empty input instead of sending an invalid patch.
        expect(item.nullable).not.toBe(true)
        expect(item.allowDefault).not.toBe(true)
        expect(cleared.error).toBe("a value is required")
        continue
      }
      expect(() => Schema.decodeUnknownSync(Config.Info)(patch)).not.toThrow()
    }
    expect(parseSettingsInput(field("budget.max_tokens"), "")).toEqual({ ok: false, error: "a value is required" })
    expect(parseSettingsInput(field("permission.bash"), "default")).toEqual({ ok: true, value: null })
  })

  test("formats values for the inline display", () => {
    expect(formatFieldValue(field("tools.lsp"), true)).toBe("on")
    expect(formatFieldValue(field("tools.lsp"), false)).toBe("off")
    expect(formatFieldValue(field("model"), undefined)).toBe("not set")
    expect(formatFieldValue(field("context_profile"), null)).toBe("default")
    expect(formatFieldValue(field("budget.max_tokens"), 120_000)).toBe("120000")
  })
})

const infra = CrossSpawnSpawner.defaultLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
)

const emptyAccount = Layer.mock(Account.Service)({
  active: () => Effect.succeed(Option.none()),
  activeOrg: () => Effect.succeed(Option.none()),
})

const emptyAuth = Layer.mock(Auth.Service)({
  all: () => Effect.succeed({}),
})

const noopNpm = Layer.mock(Npm.Service)({
  install: () => Effect.void,
  add: () => Effect.die("not implemented"),
  which: () => Effect.succeed(Option.none()),
})

const configLayer = Config.layer.pipe(
  Layer.provide(EffectFlock.defaultLayer),
  Layer.provide(AppFileSystem.defaultLayer),
  Layer.provide(Env.defaultLayer),
  Layer.provide(emptyAuth),
  Layer.provide(emptyAccount),
  Layer.provideMerge(infra),
  Layer.provide(noopNpm),
)

const updateConfig = (config: Config.Info) =>
  Effect.runPromise(Config.Service.use((svc) => svc.update(config)).pipe(Effect.scoped, Effect.provide(configLayer)))

const loadConfig = () =>
  Effect.runPromise(Config.Service.use((svc) => svc.get()).pipe(Effect.scoped, Effect.provide(configLayer)))

function writePermissionConfig(dir: string, permission: unknown) {
  return Bun.write(
    path.join(dir, ".nocowboy", "nocowboy.jsonc"),
    JSON.stringify({ $schema: "https://nocowboy.dev/config.json", permission }, null, 2),
  )
}

describe("settings save persistence", () => {
  test("per-pattern permission rules survive a Settings save", async () => {
    await using tmp = await tmpdir({
      init: (dir) => writePermissionConfig(dir, { bash: { "*": "ask", "git status": "allow" } }),
    })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        await saveSettingsField({
          field: field("permission.bash"),
          value: "deny",
          directory: tmp.path,
          config: { permission: { bash: { "*": "ask", "git status": "allow" } } },
          update: (input) => updateConfig(input.config as Config.Info),
        })

        // The jsonc patch rewrites only permission.bash."*"; the custom
        // per-pattern rule must remain in the file.
        const written = await Filesystem.readJson<{ permission: { bash: Record<string, string> } }>(
          path.join(tmp.path, ".nocowboy", "nocowboy.jsonc"),
        )
        expect(written.permission.bash).toEqual({ "*": "deny", "git status": "allow" })

        const loaded = await loadConfig()
        expect(loaded.permission?.bash).toEqual({ "*": "deny", "git status": "allow" })
      },
    })
  })

  test("a scalar permission shorthand is promoted to a wildcard and preserved", async () => {
    await using tmp = await tmpdir({ init: (dir) => writePermissionConfig(dir, "allow") })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        await saveSettingsField({
          field: field("permission.bash"),
          value: "deny",
          directory: tmp.path,
          config: { permission: "allow" },
          update: (input) => updateConfig(input.config as Config.Info),
        })

        // The server replaces the scalar `permission` node with the patch, which
        // carries the shorthand forward as `"*": "allow"`.
        const written = await Filesystem.readJson<{ permission: Record<string, unknown> }>(
          path.join(tmp.path, ".nocowboy", "nocowboy.jsonc"),
        )
        expect(written.permission).toEqual({ "*": "allow", bash: { "*": "deny" } })

        const loaded = await loadConfig()
        expect((loaded.permission as Record<string, unknown>)["*"]).toBe("allow")
        expect(loaded.permission?.bash).toEqual({ "*": "deny" })
      },
    })
  })

  test("a field saved through config.update lands in the config file and survives reload", async () => {
    await using tmp = await tmpdir()
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        await saveSettingsField({
          field: field("compaction.auto"),
          value: false,
          directory: tmp.path,
          update: (input) => updateConfig(input.config as Config.Info),
        })

        const written = await Filesystem.readJson<{ compaction: { auto: boolean; prune: boolean } }>(
          path.join(tmp.path, ".nocowboy", "nocowboy.jsonc"),
        )
        expect(written.compaction.auto).toBe(false)

        // Re-read through the Config service, which is what a restart does.
        const loaded = await loadConfig()
        expect(loaded.compaction?.auto).toBe(false)
      },
    })
  })
})
