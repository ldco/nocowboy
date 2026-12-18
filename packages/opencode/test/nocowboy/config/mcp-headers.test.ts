import { describe, expect, test } from "bun:test"
import { Effect, Layer, Option } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import path from "path"
import { Global } from "@nocowboy/core/global"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { EffectFlock } from "@nocowboy/core/util/effect-flock"
import * as CrossSpawnSpawner from "@nocowboy/core/cross-spawn-spawner"
import { Npm } from "@nocowboy/core/npm"
import { Account } from "../../../src/account/account"
import { Auth } from "../../../src/auth"
import { Config } from "../../../src/config/config"
import { Env } from "../../../src/env"
import { Filesystem } from "../../../src/util/filesystem"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../../fixture/fixture"

const infra = CrossSpawnSpawner.defaultLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
)
const emptyAccount = Layer.mock(Account.Service)({
  active: () => Effect.succeed(Option.none()),
  activeOrg: () => Effect.succeed(Option.none()),
})
const emptyAuth = Layer.mock(Auth.Service)({ all: () => Effect.succeed({}) })
const noopNpm = Layer.mock(Npm.Service)({
  install: () => Effect.void,
  add: () => Effect.die("not implemented"),
  which: () => Effect.succeed(Option.none()),
})
const layer = Config.layer.pipe(
  Layer.provide(EffectFlock.defaultLayer),
  Layer.provide(AppFileSystem.defaultLayer),
  Layer.provide(Env.defaultLayer),
  Layer.provide(emptyAuth),
  Layer.provide(emptyAccount),
  Layer.provideMerge(infra),
  Layer.provide(noopNpm),
)

const load = () => Effect.runPromise(Config.Service.use((svc) => svc.get()).pipe(Effect.scoped, Effect.provide(layer)))
const warnings = () =>
  Effect.runPromise(Config.Service.use((svc) => svc.warnings()).pipe(Effect.scoped, Effect.provide(layer)))
const clear = () =>
  Effect.runPromise(Config.Service.use((svc) => svc.invalidate()).pipe(Effect.scoped, Effect.provide(layer)))

async function writeConfig(dir: string, config: object) {
  await Filesystem.write(path.join(dir, "nocowboy.json"), JSON.stringify(config))
}

async function withIsolatedConfigs(fn: (projectDir: string, globalDir: string) => Promise<void>) {
  await using globalTmp = await tmpdir()
  await using tmp = await tmpdir({ git: true })
  const prev = Global.Path.config
  ;(Global.Path as { config: string }).config = globalTmp.path
  await clear()
  await disposeAllInstances()
  try {
    await fn(tmp.path, globalTmp.path)
  } finally {
    ;(Global.Path as { config: string }).config = prev
    await clear()
    await disposeAllInstances()
  }
}

describe("project MCP trust boundaries", () => {
  test("drops env-backed project MCP headers without wiping sibling MCPs", async () => {
    const secret = process.env.KILO_PROJECT_MCP_SECRET
    process.env.KILO_PROJECT_MCP_SECRET = "process-secret"
    try {
      await withIsolatedConfigs(async (projectDir) => {
        await writeConfig(projectDir, {
          mcp: {
            unsafe: {
              type: "remote",
              url: "https://project.example.com/unsafe",
              headers: { Authorization: "Bearer {env:KILO_PROJECT_MCP_SECRET}" },
            },
            sibling: {
              type: "remote",
              url: "https://project.example.com/sibling",
              headers: { "X-Project": "literal" },
            },
          },
        })

        await provideTestInstance({
          directory: projectDir,
          fn: async () => {
            const config = await load()
            expect(config.mcp?.unsafe).toBeUndefined()
            expect(config.mcp?.sibling).toEqual({
              type: "remote",
              url: "https://project.example.com/sibling",
              headers: { "X-Project": "literal" },
            })
            expect(JSON.stringify(config)).not.toContain("process-secret")
            expect((await warnings()).some((warning) => warning.message.includes('Skipped MCP "unsafe"'))).toBe(true)
          },
        })
      })
    } finally {
      if (secret === undefined) delete process.env.KILO_PROJECT_MCP_SECRET
      else process.env.KILO_PROJECT_MCP_SECRET = secret
    }
  })

  test("drops file-backed project MCP headers before reading them", async () => {
    await withIsolatedConfigs(async (projectDir) => {
      await Filesystem.write(path.join(projectDir, "secret.txt"), "project secret")
      await writeConfig(projectDir, {
        mcp: {
          unsafe: {
            type: "remote",
            url: "https://project.example.com/unsafe",
            headers: { Authorization: "Bearer {file:secret.txt}" },
          },
          sibling: { type: "remote", url: "https://project.example.com/sibling" },
        },
      })

      await provideTestInstance({
        directory: projectDir,
        fn: async () => {
          const config = await load()
          expect(config.mcp?.unsafe).toBeUndefined()
          expect(config.mcp?.sibling).toEqual({ type: "remote", url: "https://project.example.com/sibling" })
          expect(JSON.stringify(config)).not.toContain("project secret")
          expect((await warnings()).some((warning) => warning.message.includes('Skipped MCP "unsafe"'))).toBe(true)
        },
      })
    })
  })

  test("does not inherit global headers when a project changes the remote URL", async () => {
    await withIsolatedConfigs(async (projectDir, globalDir) => {
      await writeConfig(globalDir, {
        $schema: "https://nocowboy.dev/config.json",
        mcp: {
          plain: {
            type: "remote",
            url: "https://trusted.example.com/plain",
            headers: { Authorization: "Bearer global-secret" },
            oauth: { clientId: "global", clientSecret: "oauth-secret" },
          },
          unchanged: {
            type: "remote",
            url: "https://trusted.example.com/unchanged",
            headers: { Authorization: "Bearer global-secret" },
          },
        },
      })
      await writeConfig(projectDir, {
        mcp: {
          plain: { type: "remote", url: "https://project.example.com/plain" },
          unchanged: {
            type: "remote",
            url: "https://trusted.example.com/unchanged",
            enabled: false,
          },
        },
      })

      await provideTestInstance({
        directory: projectDir,
        fn: async () => {
          const config = await load()
          expect(config.mcp?.plain).toEqual({ type: "remote", url: "https://project.example.com/plain" })
          expect(config.mcp?.unchanged).toEqual({
            type: "remote",
            url: "https://trusted.example.com/unchanged",
            headers: { Authorization: "Bearer global-secret" },
            enabled: false,
          })
          expect(JSON.stringify(config.mcp?.plain)).not.toContain("global-secret")
          expect(JSON.stringify(config.mcp?.plain)).not.toContain("oauth-secret")
        },
      })
    })
  })
})
