import {
  test,
  expect,
  tmpdir,
  Filesystem,
  path,
  Config,
  ConfigParse,
  load,
  warnings,
  writeConfig,
  provideTestInstance,
} from "./support"

test("validates config schema and reports warning on invalid fields", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await writeConfig(dir, {
        $schema: "https://nocowboy.dev/config.json",
        invalid_field: "should cause error",
      })
    },
  })
  await provideTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      // invalid schema surfaces as warnings, not a throw
      await load(ctx)
      const issues = await warnings(ctx)
      expect(issues.length).toBeGreaterThan(0)
    },
  })
})
// kilocode_change end

// kilocode_change start

test("reports warning for invalid JSON", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(path.join(dir, "nocowboy.json"), "{ invalid json }")
    },
  })
  await provideTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      // invalid JSON surfaces as a warning, not a throw
      await load(ctx)
      const issues = await warnings(ctx)
      expect(issues.length).toBeGreaterThan(0)
    },
  })
})
// kilocode_change end

test("progress config bounds are enforced by the schema", () => {
  const valid = ConfigParse.schema(
    Config.Info,
    { progress: { stall_ms: 1_000, loop_repeats: 2, loop_window_ms: 1_000 } },
    "test",
  )
  expect(valid.progress).toEqual({ stall_ms: 1_000, loop_repeats: 2, loop_window_ms: 1_000 })

  for (const progress of [
    { stall_ms: 0 },
    { stall_ms: -1 },
    { stall_ms: 999 },
    { stall_ms: 86_400_001 },
    { loop_repeats: 1 },
    { loop_repeats: 101 },
    { loop_window_ms: 999 },
  ]) {
    expect(() => ConfigParse.schema(Config.Info, { progress }, "test")).toThrow()
  }
})

test("config parser preserves permission order while rejecting unknown top-level keys", () => {
  const config = ConfigParse.schema(
    Config.Info,
    {
      permission: {
        bash: "allow",
        "*": "deny",
        edit: "ask",
      },
    },
    "test",
  )

  expect(Object.keys(config.permission!)).toEqual(["bash", "*", "edit"])
  try {
    ConfigParse.schema(Config.Info, { invalid_field: true }, "test")
    throw new Error("expected config parse to fail")
  } catch (err) {
    const error = err as { data?: { issues?: Array<{ code?: string; keys?: string[]; path?: string[] }> } }
    expect(error.data?.issues?.[0]).toMatchObject({ code: "unrecognized_keys", keys: ["invalid_field"], path: [] })
  }
})

// MCP config merging tests

// kilocode_change start - regression for `env` alias on local MCP entries
