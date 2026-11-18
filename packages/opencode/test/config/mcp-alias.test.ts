import { test, expect, tmpdir, withTestInstance, Filesystem, path, fs, it, load } from "./support"

test("local mcp accepts `env` as an alias for `environment`", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            context7: {
              type: "local",
              command: ["npx", "-y", "@upstash/context7-mcp"],
              env: { CONTEXT7_API_KEY: "test-key" },
              enabled: true,
            },
          },
        }),
      )
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.mcp?.context7).toEqual({
        type: "local",
        command: ["npx", "-y", "@upstash/context7-mcp"],
        environment: { CONTEXT7_API_KEY: "test-key" },
        enabled: true,
      })
    },
  })
})

test("local mcp prefers `environment` over `env` when both are present", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            context7: {
              type: "local",
              command: ["npx", "-y", "@upstash/context7-mcp"],
              environment: { CONTEXT7_API_KEY: "from-environment" },
              env: { CONTEXT7_API_KEY: "from-env" },
            },
          },
        }),
      )
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.mcp?.context7).toEqual({
        type: "local",
        command: ["npx", "-y", "@upstash/context7-mcp"],
        environment: { CONTEXT7_API_KEY: "from-environment" },
      })
    },
  })
})
// kilocode_change end

test("local .nocowboy config can override MCP from project config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      // Project config with disabled MCP
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            docs: {
              type: "remote",
              url: "https://docs.example.com/mcp",
              enabled: false,
            },
          },
        }),
      )
      // Local .nocowboy directory config enables it
      const opencodeDir = path.join(dir, ".nocowboy")
      await fs.mkdir(opencodeDir, { recursive: true })
      await Filesystem.write(
        path.join(opencodeDir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            docs: {
              type: "remote",
              url: "https://docs.example.com/mcp",
              enabled: true,
            },
          },
        }),
      )
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      expect(config.mcp?.docs?.enabled).toBe(true)
    },
  })
})
