import { test, expect, describe, mock, afterEach, beforeEach } from "bun:test"
import { Effect, Layer, Option } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Config } from "@/config/config"
import { ConfigManaged } from "@/config/managed"
import { ConfigParse } from "../../src/config/parse"
import { EffectFlock } from "@nocowboy/core/util/effect-flock"

import { InstanceRef } from "../../src/effect/instance-ref"
import type { InstanceContext } from "../../src/project/instance-context"
import { Auth } from "../../src/auth"
import { Account } from "../../src/account/account"
import { AccessToken, AccountID, OrgID } from "../../src/account/schema"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { Env } from "../../src/env"
import { provideTestInstance, provideTmpdirInstance, withTestInstance } from "../fixture/fixture"
import { tmpdir } from "../fixture/fixture"
import { InstanceRuntime } from "@/project/instance-runtime"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { testEffect } from "../lib/effect"
import { emptyAccount, emptyAuth, infra, layer, noopNpm, testFlock } from "./support-layers"

import path from "path"
import fs from "fs/promises"
import { pathToFileURL } from "url"
import { Global } from "@nocowboy/core/global"
import { ProjectID } from "../../src/project/schema"
import { Filesystem } from "@/util/filesystem"
import { ConfigPlugin } from "@/config/plugin"
import { Npm } from "@nocowboy/core/npm"
import { isIndexingPlugin } from "@nocowboy/indexing/detect" // kilocode_change
import { isAtomicChatPlugin } from "@/nocowboy/atomic-chat-feature" // kilocode_change

const it = testEffect(layer)

const provideCurrentInstance = <A, E, R>(effect: Effect.Effect<A, E, R>, ctx: InstanceContext) =>
  effect.pipe(Effect.provideService(InstanceRef, ctx))

const load = (ctx: InstanceContext) =>
  Effect.runPromise(
    Config.Service.use((svc) => provideCurrentInstance(svc.get(), ctx)).pipe(Effect.scoped, Effect.provide(layer)),
  )
const save = (config: Config.Info, ctx: InstanceContext) =>
  Effect.runPromise(
    Config.Service.use((svc) => provideCurrentInstance(svc.update(config), ctx)).pipe(
      Effect.scoped,
      Effect.provide(layer),
    ),
  )
const saveGlobal = (config: Config.Info) =>
  Effect.runPromise(
    Config.Service.use((svc) => svc.updateGlobal(config)).pipe(
      Effect.map((result) => result.info),
      Effect.scoped,
      Effect.provide(layer),
    ),
  )
const clear = async (wait = false) => {
  await Effect.runPromise(Config.Service.use((svc) => svc.invalidate()).pipe(Effect.scoped, Effect.provide(layer)))
  if (wait) await InstanceRuntime.disposeAllInstances()
}
const listDirs = (ctx: InstanceContext) =>
  Effect.runPromise(
    Config.Service.use((svc) => provideCurrentInstance(svc.directories(), ctx)).pipe(
      Effect.scoped,
      Effect.provide(layer),
    ),
  )
// kilocode_change start
const warnings = (ctx: InstanceContext) =>
  Effect.runPromise(
    Config.Service.use((svc) => provideCurrentInstance(svc.warnings(), ctx)).pipe(Effect.scoped, Effect.provide(layer)),
  )
// kilocode_change end
const ready = (ctx: InstanceContext) =>
  Effect.runPromise(
    Config.Service.use((svc) => provideCurrentInstance(svc.waitForDependencies(), ctx)).pipe(
      Effect.scoped,
      Effect.provide(layer),
    ),
  )

// Get managed config directory from environment (set in preload.ts)
const managedConfigDir = process.env.NOCOWBOY_TEST_MANAGED_CONFIG_DIR!

beforeEach(async () => {
  await clear(true)
})

afterEach(async () => {
  await fs.rm(managedConfigDir, { force: true, recursive: true }).catch(() => {})
  await clear(true)
})

async function writeManagedSettings(settings: object, filename = "nocowboy.json") {
  await fs.mkdir(managedConfigDir, { recursive: true })
  await Filesystem.write(path.join(managedConfigDir, filename), JSON.stringify(settings))
}

async function writeConfig(dir: string, config: object, name = "nocowboy.json") {
  await Filesystem.write(path.join(dir, name), JSON.stringify(config))
}

export {
  AccessToken,
  Account,
  AccountID,
  AppFileSystem,
  Auth,
  ConfigPlugin,
  emptyAccount,
  emptyAuth,
  Env,
  infra,
  InstanceRef,
  isAtomicChatPlugin,
  isIndexingPlugin,
  noopNpm,
  OrgID,
  pathToFileURL,
  provideTestInstance,
  provideTmpdirInstance,
  testFlock,
  test,
  expect,
  describe,
  mock,
  Effect,
  Layer,
  Option,
  tmpdir,
  withTestInstance,
  Filesystem,
  path,
  fs,
  Global,
  InstanceRuntime,
  Config,
  ConfigParse,
  ConfigManaged,
  layer,
  it,
  load,
  save,
  saveGlobal,
  clear,
  listDirs,
  warnings,
  ready,
  writeConfig,
  writeManagedSettings,
  managedConfigDir,
}
