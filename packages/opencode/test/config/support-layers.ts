import { Effect, Layer, Option } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Npm } from "@nocowboy/core/npm"
import { EffectFlock } from "@nocowboy/core/util/effect-flock"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { Config } from "@/config/config"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { Env } from "../../src/env"

/** Infra layer that provides FileSystem, Path, ChildProcessSpawner for test fixtures */
export const infra = CrossSpawnSpawner.defaultLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
)

export const emptyAccount = Layer.mock(Account.Service)({
  active: () => Effect.succeed(Option.none()),
  activeOrg: () => Effect.succeed(Option.none()),
})

export const emptyAuth = Layer.mock(Auth.Service)({
  all: () => Effect.succeed({}),
})

export const testFlock = EffectFlock.defaultLayer

export const noopNpm = Layer.mock(Npm.Service)({
  install: () => Effect.void,
  add: () => Effect.die("not implemented"),
  which: () => Effect.succeed(Option.none()),
})

export const layer = Config.layer.pipe(
  Layer.provide(testFlock),
  Layer.provide(AppFileSystem.defaultLayer),
  Layer.provide(Env.defaultLayer),
  Layer.provide(emptyAuth),
  Layer.provide(emptyAccount),
  Layer.provideMerge(infra),
  Layer.provide(noopNpm),
)
