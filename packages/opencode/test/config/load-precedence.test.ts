import { test, expect, tmpdir, withTestInstance, Filesystem, path, fs, Config, load, writeConfig } from "./support"

test("prefers .nocowboy directory config over legacy .kilo", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(
        path.join(dir, ".kilo", "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          model: "legacy/model",
        }),
      )
      await Filesystem.write(
        path.join(dir, ".nocowboy", "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          model: "new/model",
        }),
      )
    },
  })

  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.model).toBe("new/model")
    },
  })
})
// kilocode_change end

// Upstream b793bf788f: project config is untrusted, so {env:} is not substituted.

test("does not substitute env variables in project config", async () => {
  const originalEnv = process.env["TEST_VAR"]
  process.env["TEST_VAR"] = "test-user"

  try {
    await using tmp = await tmpdir({
      init: async (dir) => {
        await writeConfig(dir, {
          $schema: "https://nocowboy.dev/config.json",
          username: "{env:TEST_VAR}",
        })
      },
    })
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        const config = await load(ctx)
        expect(config.username).not.toBe("test-user")
      },
    })
  } finally {
    if (originalEnv !== undefined) {
      process.env["TEST_VAR"] = originalEnv
    } else {
      delete process.env["TEST_VAR"]
    }
  }
})

// Upstream b793bf788f: project config is untrusted, so {env:...} is rejected instead of resolved.

test("does not resolve env variables from untrusted project config", async () => {
  const originalEnv = process.env["PRESERVE_VAR"]
  process.env["PRESERVE_VAR"] = "secret_value"

  try {
    await using tmp = await tmpdir({
      init: async (dir) => {
        // Config without $schema - should trigger auto-add
        await Filesystem.write(
          path.join(dir, "nocowboy.json"),
          JSON.stringify({
            username: "{env:PRESERVE_VAR}",
          }),
        )
      },
    })
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        const config = await load(ctx)
        // Untrusted project config must not resolve env references.
        expect(config.username).not.toBe("secret_value")

        // The token is preserved on disk and never replaced with the secret. Because substitution is
        // rejected before parsing, the $schema auto-add never runs for this file either.
        const content = await Filesystem.readText(path.join(tmp.path, "nocowboy.json"))
        expect(content).toContain("{env:PRESERVE_VAR}")
        expect(content).not.toContain("secret_value")
      },
    })
  } finally {
    if (originalEnv !== undefined) {
      process.env["PRESERVE_VAR"] = originalEnv
    } else {
      delete process.env["PRESERVE_VAR"]
    }
  }
})

test("loads config from .nocowboy directory", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const opencodeDir = path.join(dir, ".nocowboy")
      await fs.mkdir(opencodeDir, { recursive: true })
      const agentDir = path.join(opencodeDir, "agent")
      await fs.mkdir(agentDir, { recursive: true })

      await Filesystem.write(
        path.join(agentDir, "test.md"),
        `---
model: test/model
---
Test agent prompt`,
      )
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.agent?.["test"]).toEqual(
        expect.objectContaining({
          name: "test",
          model: "test/model",
          prompt: "Test agent prompt",
        }),
      )
    },
  })
})
