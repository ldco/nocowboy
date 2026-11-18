import { test, expect, tmpdir, withTestInstance, Filesystem, path, it, load } from "./support"

test("project config can override MCP server enabled status", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      // kilocode_change start — base config in .json, override in .jsonc (jsonc loads second and wins)
      // Simulates a base config with disabled MCP
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            jira: {
              type: "remote",
              url: "https://jira.example.com/mcp",
              enabled: false,
            },
            wiki: {
              type: "remote",
              url: "https://wiki.example.com/mcp",
              enabled: false,
            },
          },
        }),
      )
      // Override config enables just jira
      await Filesystem.write(
        path.join(dir, "nocowboy.jsonc"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            jira: {
              type: "remote",
              url: "https://jira.example.com/mcp",
              enabled: true,
            },
          },
        }),
      )
      // kilocode_change end
    },
  })
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const config = await load(ctx)
      // jira should be enabled (overridden by project config)
      expect(config.mcp?.jira).toEqual({
        type: "remote",
        url: "https://jira.example.com/mcp",
        enabled: true,
      })
      // wiki should still be disabled (not overridden)
      expect(config.mcp?.wiki).toEqual({
        type: "remote",
        url: "https://wiki.example.com/mcp",
        enabled: false,
      })
    },
  })
})

test("MCP config deep merges preserving base config properties", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      // kilocode_change start — base config in .json, override in .jsonc (jsonc loads second and wins)
      // Base config with full MCP definition
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            myserver: {
              type: "remote",
              url: "https://myserver.example.com/mcp",
              enabled: false,
              headers: {
                "X-Custom-Header": "value",
              },
            },
          },
        }),
      )
      // Override just enables it, should preserve other properties
      // kilocode_change end
      await Filesystem.write(
        path.join(dir, "nocowboy.jsonc"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          mcp: {
            myserver: {
              type: "remote",
              url: "https://myserver.example.com/mcp",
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
      expect(config.mcp?.myserver).toEqual({
        type: "remote",
        url: "https://myserver.example.com/mcp",
        enabled: true,
        headers: {
          "X-Custom-Header": "value",
        },
      })
    },
  })
})
