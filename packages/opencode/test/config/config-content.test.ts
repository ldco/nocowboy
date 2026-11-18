import { test, expect, describe, tmpdir, withTestInstance, Filesystem, path, load } from "./support"

describe("NOCOWBOY_CONFIG_CONTENT token substitution", () => {
  test("substitutes {env:} tokens in NOCOWBOY_CONFIG_CONTENT", async () => {
    const originalEnv = process.env["NOCOWBOY_CONFIG_CONTENT"]
    const originalTestVar = process.env["TEST_CONFIG_VAR"]
    process.env["TEST_CONFIG_VAR"] = "test_api_key_12345"
    process.env["NOCOWBOY_CONFIG_CONTENT"] = JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      username: "{env:TEST_CONFIG_VAR}",
    })

    try {
      await using tmp = await tmpdir()
      await withTestInstance({
        directory: tmp.path,
        fn: async (ctx) => {
          const config = await load(ctx)
          expect(config.username).toBe("test_api_key_12345")
        },
      })
    } finally {
      if (originalEnv !== undefined) {
        process.env["NOCOWBOY_CONFIG_CONTENT"] = originalEnv
      } else {
        delete process.env["NOCOWBOY_CONFIG_CONTENT"]
      }
      if (originalTestVar !== undefined) {
        process.env["TEST_CONFIG_VAR"] = originalTestVar
      } else {
        delete process.env["TEST_CONFIG_VAR"]
      }
    }
  })

  test("substitutes {file:} tokens in NOCOWBOY_CONFIG_CONTENT", async () => {
    const originalEnv = process.env["NOCOWBOY_CONFIG_CONTENT"]

    try {
      await using tmp = await tmpdir({
        init: async (dir) => {
          await Filesystem.write(path.join(dir, "api_key.txt"), "secret_key_from_file")
          process.env["NOCOWBOY_CONFIG_CONTENT"] = JSON.stringify({
            $schema: "https://opencode.ai/config.json",
            username: "{file:./api_key.txt}",
          })
        },
      })
      await withTestInstance({
        directory: tmp.path,
        fn: async (ctx) => {
          const config = await load(ctx)
          expect(config.username).toBe("secret_key_from_file")
        },
      })
    } finally {
      if (originalEnv !== undefined) {
        process.env["NOCOWBOY_CONFIG_CONTENT"] = originalEnv
      } else {
        delete process.env["NOCOWBOY_CONFIG_CONTENT"]
      }
    }
  })
})

// parseManagedPlist unit tests — pure function, no OS interaction
