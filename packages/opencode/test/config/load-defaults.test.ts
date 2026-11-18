import { test, expect, tmpdir, withTestInstance, Filesystem, path, Global, load, clear, writeConfig } from "./support"

test("loads config with defaults when no files exist", async () => {
  await using tmp = await tmpdir()
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.username).toBeDefined()
    },
  })
})

test("creates global jsonc config with schema when no global configs exist", async () => {
  await using tmp = await tmpdir()
  const prev = Global.Path.config
  ;(Global.Path as { config: string }).config = tmp.path
  await clear(true)

  try {
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        await load(ctx)
      },
    })

    const content = await Filesystem.readText(path.join(tmp.path, "nocowboy.jsonc"))
    expect(content).toContain('"$schema": "https://nocowboy.dev/config.json"')
  } finally {
    ;(Global.Path as { config: string }).config = prev
    await clear(true)
  }
})

test("does not create global config when NOCOWBOY_CONFIG_DIR is set", async () => {
  await using tmp = await tmpdir()
  await using custom = await tmpdir()
  const prevConfig = Global.Path.config
  const prevEnv = process.env.NOCOWBOY_CONFIG_DIR
  ;(Global.Path as { config: string }).config = tmp.path
  process.env.NOCOWBOY_CONFIG_DIR = custom.path
  await clear(true)

  try {
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        await load(ctx)
      },
    })

    expect(await Filesystem.exists(path.join(tmp.path, "nocowboy.jsonc"))).toBe(false)
  } finally {
    ;(Global.Path as { config: string }).config = prevConfig
    if (prevEnv === undefined) delete process.env.NOCOWBOY_CONFIG_DIR
    else process.env.NOCOWBOY_CONFIG_DIR = prevEnv
    await clear(true)
  }
})

// kilocode_change start

test("loads JSON config file", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await writeConfig(dir, {
        $schema: "https://nocowboy.dev/config.json",
        model: "test/model",
        username: "testuser",
      })
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.model).toBe("test/model")
      expect(config.username).toBe("testuser")
    },
  })
})
// kilocode_change end

// kilocode_change start

test("preserves Kilo provider free model metadata", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await writeConfig(dir, {
        $schema: "https://nocowboy.dev/config.json",
        model: "kilo/free-e2e",
        provider: {
          kilo: {
            models: {
              "free-e2e": {
                id: "free-e2e",
                isFree: true,
              },
            },
          },
        },
      })
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      const model = config.provider?.kilo?.models?.["free-e2e"]
      expect(model?.isFree).toBe(true)
    },
  })
})
// kilocode_change end

test("loads shell config field", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await writeConfig(dir, {
        $schema: "https://opencode.ai/config.json",
        shell: "bash",
      })
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.shell).toBe("bash")
    },
  })
})
