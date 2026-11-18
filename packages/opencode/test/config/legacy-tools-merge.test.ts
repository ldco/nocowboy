import { test, expect, tmpdir, withTestInstance, Filesystem, path, Global, load, clear } from "./support"

test("migrates legacy patch tool to edit permission", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          agent: {
            test: {
              tools: {
                patch: true,
              },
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
      expect(config.agent?.["test"]?.permission).toEqual({
        edit: "allow",
      })
    },
  })
})

test("migrates mixed legacy tools config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          agent: {
            test: {
              tools: {
                bash: true,
                write: true,
                read: false,
                webfetch: true,
              },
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
      expect(config.agent?.["test"]?.permission).toEqual({
        bash: "allow",
        edit: "allow",
        read: "deny",
        webfetch: "allow",
      })
    },
  })
})

test("merges legacy tools with existing permission config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Filesystem.write(
        path.join(dir, "nocowboy.json"),
        JSON.stringify({
          $schema: "https://nocowboy.dev/config.json",
          agent: {
            test: {
              permission: {
                glob: "allow",
              },
              tools: {
                bash: true,
              },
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
      expect(config.agent?.["test"]?.permission).toEqual({
        glob: "allow",
        bash: "allow",
      })
    },
  })
})

test("permission config preserves user key order", async () => {
  // ConfigPermission.Info is a StructWithRest schema — the decoder reorders
  // keys into declaration-order for known permission names (edit, read,
  // todowrite, external_directory are declared in `config/permission.ts`),
  // followed by rest keys in the user's insertion order.
  //
  // Rule precedence is NOT affected by this reordering: `Permission.fromConfig`
  // sorts wildcards before specifics before iterating. See the
  // "fromConfig - specific key beats wildcard regardless of JSON key order"
  // test in test/permission/next.test.ts for the behavioural guarantee.
  // kilocode_change start — isolate from global config to prevent cross-test contamination
  // (migrateBashPermission may write permission.bash to a global config file created by other
  // test files running in parallel, which mergeDeep then prepends to the project permission keys)
  await using globalTmp = await tmpdir()
  const prev = Global.Path.config
  ;(Global.Path as { config: string }).config = globalTmp.path
  await clear(true)
  try {
    // kilocode_change end
    await using tmp = await tmpdir({
      init: async (dir) => {
        await Filesystem.write(
          path.join(dir, "nocowboy.json"), // kilocode_change
          JSON.stringify({
            $schema: "https://nocowboy.dev/config.json", // kilocode_change
            permission: {
              "*": "deny",
              edit: "ask",
              write: "ask",
              external_directory: "ask",
              read: "allow",
              todowrite: "allow",
              "thoughts_*": "allow",
              "reasoning_model_*": "allow",
              "tools_*": "allow",
              "pr_comments_*": "allow",
            },
          }),
        )
      },
    })
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        const config = await load(ctx)
        expect(Object.keys(config.permission!)).toEqual([
          "*",
          "edit",
          "write",
          "external_directory",
          "read",
          "todowrite",
          "thoughts_*",
          "reasoning_model_*",
          "tools_*",
          "pr_comments_*",
        ])
      },
    })
    // kilocode_change start
  } finally {
    ;(Global.Path as { config: string }).config = prev
    await clear(true)
  }
  // kilocode_change end
})
