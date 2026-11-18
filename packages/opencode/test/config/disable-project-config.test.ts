import { test, expect, describe, tmpdir, withTestInstance, Filesystem, path, fs, load, listDirs } from "./support"

describe("NOCOWBOY_DISABLE_PROJECT_CONFIG", () => {
  test("skips project config files when flag is set", async () => {
    const originalEnv = process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
    process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = "true"

    try {
      await using tmp = await tmpdir({
        init: async (dir) => {
          // Create a project config that would normally be loaded
          await Filesystem.write(
            path.join(dir, "nocowboy.json"),
            JSON.stringify({
              $schema: "https://nocowboy.dev/config.json",
              model: "project/model",
              username: "project-user",
            }),
          )
        },
      })
      await withTestInstance({
        directory: tmp.path,
        fn: async (ctx) => {
          const config = await load(ctx)
          // Project config should NOT be loaded - model should be default, not "project/model"
          expect(config.model).not.toBe("project/model")
          expect(config.username).not.toBe("project-user")
        },
      })
    } finally {
      if (originalEnv === undefined) {
        delete process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
      } else {
        process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = originalEnv
      }
    }
  })

  test("skips project .nocowboy/ directories when flag is set", async () => {
    // kilocode_change - test .nocowboy/ directory (the test body writes to .nocowboy/command/)
    const originalEnv = process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
    process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = "true"

    try {
      await using tmp = await tmpdir({
        init: async (dir) => {
          // Create a .nocowboy directory with a command
          const opencodeDir = path.join(dir, ".nocowboy", "command")
          await fs.mkdir(opencodeDir, { recursive: true })
          await Filesystem.write(path.join(opencodeDir, "test-cmd.md"), "# Test Command\nThis is a test command.")
        },
      })
      await withTestInstance({
        directory: tmp.path,
        fn: async (ctx) => {
          const directories = await listDirs(ctx)
          // Project .nocowboy should NOT be in directories list  // kilocode_change
          const hasProjectOpencode = directories.some((d) => d.startsWith(tmp.path))
          expect(hasProjectOpencode).toBe(false)
        },
      })
    } finally {
      if (originalEnv === undefined) {
        delete process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
      } else {
        process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = originalEnv
      }
    }
  })

  test("still loads global config when flag is set", async () => {
    const originalEnv = process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
    process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = "true"

    try {
      await using tmp = await tmpdir()
      await withTestInstance({
        directory: tmp.path,
        fn: async (ctx) => {
          // Should still get default config (from global or defaults)
          const config = await load(ctx)
          expect(config).toBeDefined()
          expect(config.username).toBeDefined()
        },
      })
    } finally {
      if (originalEnv === undefined) {
        delete process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"]
      } else {
        process.env["NOCOWBOY_DISABLE_PROJECT_CONFIG"] = originalEnv
      }
    }
  })
})
