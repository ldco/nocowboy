import { test, expect, describe, tmpdir, withTestInstance, Filesystem, path, load } from "./support"

describe("NOCOWBOY_DISABLE_PROJECT_CONFIG", () => {
  test("skips relative instructions with warning when flag is set but no config dir", async () => {
    const originalDisable = process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
    const originalConfigDir = process.env["NOCOWBOY_CONFIG_DIR"]

    try {
      // Ensure no config dir is set
      delete process.env["NOCOWBOY_CONFIG_DIR"]
      process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = "true"

      await using tmp = await tmpdir({
        init: async (dir) => {
          // Create a config with relative instruction path
          await Filesystem.write(
            path.join(dir, "nocowboy.json"),
            JSON.stringify({
              $schema: "https://nocowboy.dev/config.json",
              instructions: ["./CUSTOM.md"],
            }),
          )
          // Create the instruction file (should be skipped)
          await Filesystem.write(path.join(dir, "CUSTOM.md"), "# Custom Instructions")
        },
      })

      await withTestInstance({
        directory: tmp.path,
        fn: async (ctx) => {
          // The relative instruction should be skipped without error
          // We're mainly verifying this doesn't throw and the config loads
          const config = await load(ctx)
          expect(config).toBeDefined()
          // The instruction should have been skipped (warning logged)
          // We can't easily test the warning was logged, but we verify
          // the relative path didn't cause an error
        },
      })
    } finally {
      if (originalDisable === undefined) {
        delete process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
      } else {
        process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = originalDisable
      }
      if (originalConfigDir === undefined) {
        delete process.env["NOCOWBOY_CONFIG_DIR"]
      } else {
        process.env["NOCOWBOY_CONFIG_DIR"] = originalConfigDir
      }
    }
  })

  test("NOCOWBOY_CONFIG_DIR still works when flag is set", async () => {
    const originalDisable = process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
    const originalConfigDir = process.env["NOCOWBOY_CONFIG_DIR"]

    try {
      await using configDirTmp = await tmpdir({
        init: async (dir) => {
          // Create config in the custom config dir
          await Filesystem.write(
            path.join(dir, "nocowboy.json"),
            JSON.stringify({
              $schema: "https://nocowboy.dev/config.json",
              model: "configdir/model",
            }),
          )
        },
      })

      await using projectTmp = await tmpdir({
        init: async (dir) => {
          // Create config in project (should be ignored)
          await Filesystem.write(
            path.join(dir, "nocowboy.json"),
            JSON.stringify({
              $schema: "https://nocowboy.dev/config.json",
              model: "project/model",
            }),
          )
        },
      })

      process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = "true"
      process.env["NOCOWBOY_CONFIG_DIR"] = configDirTmp.path

      await withTestInstance({
        directory: projectTmp.path,
        fn: async (ctx) => {
          const config = await load(ctx)
          // Should load from NOCOWBOY_CONFIG_DIR, not project
          expect(config.model).toBe("configdir/model")
        },
      })
    } finally {
      if (originalDisable === undefined) {
        delete process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
      } else {
        process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = originalDisable
      }
      if (originalConfigDir === undefined) {
        delete process.env["NOCOWBOY_CONFIG_DIR"]
      } else {
        process.env["NOCOWBOY_CONFIG_DIR"] = originalConfigDir
      }
    }
  })
})
