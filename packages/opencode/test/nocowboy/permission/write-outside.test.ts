// blockWritesOutsideWorkingDirectories — file mutations may not leave the
// working directories in any permission mode. These tests drive the real
// permission service (config parsing, rule resolution, hard vetoes) and the
// real Write tool; nothing mocks the engine.
import { afterEach, describe, expect } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import os from "os"
import path from "path"
import fs from "fs/promises"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Agent } from "../../../src/agent/agent"
import { Bus } from "../../../src/bus"
import * as Config from "../../../src/config/config"
import { Format } from "../../../src/format"
import { LSP } from "../../../src/lsp/lsp"
import { Permission } from "../../../src/permission"
import { PermissionID } from "../../../src/permission/schema"
import { MessageID, SessionID } from "../../../src/session/schema"
import { Truncate } from "../../../src/tool/truncate"
import { WriteTool } from "../../../src/tool/write"
import type * as Tool from "../../../src/tool/tool"
import { TestInstance, disposeAllInstances, provideTmpdirInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const bus = Bus.layer
const env = Layer.mergeAll(
  Permission.layer.pipe(Layer.provide(bus), Layer.provide(Config.defaultLayer)),
  Config.defaultLayer,
  bus,
  CrossSpawnSpawner.defaultLayer,
  AppFileSystem.defaultLayer,
  LSP.defaultLayer,
  Format.defaultLayer,
  Truncate.defaultLayer,
  Agent.defaultLayer,
)
const it = testEffect(env)

afterEach(async () => {
  await disposeAllInstances()
})

const sessionID = SessionID.make("ses_write_outside")
const messageID = MessageID.make("msg_write_outside")

const ask = (input: Permission.AskInput) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.ask(input)
  })

const list = () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.list()
  })

const reply = (input: Permission.ReplyInput) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.reply(input)
  })

const waitForPending = () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    for (let i = 0; i < 200; i++) {
      const items = yield* permission.list()
      if (items.length > 0) return items
      yield* Effect.sleep("10 millis")
    }
    return yield* Effect.fail(new Error("timed out waiting for pending permission request"))
  })

function expectFailure<E>(exit: Exit.Exit<unknown, E>, ErrorClass: new (...args: any[]) => unknown) {
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(ErrorClass)
}

/** A sibling of the instance directory: guaranteed to be outside the working directories. */
const externalRoot = (dir: string) =>
  path.resolve(path.dirname(dir), `nocowboy-external-${Math.random().toString(36).slice(2)}`)

function writeRequest(input: {
  root: string
  ruleset?: Permission.Ruleset
  hardRuleset?: Permission.Ruleset
  filepath?: string
  access?: "write"
}) {
  const pattern = path.join(input.root, "*")
  return {
    id: PermissionID.make(`permission_${Math.random().toString(36).slice(2)}`),
    sessionID,
    permission: "external_directory",
    patterns: [pattern],
    metadata: {
      filepath: input.filepath ?? path.join(input.root, "main.ts"),
      parentDir: input.root,
      ...(input.access ? { access: input.access } : {}),
    },
    always: [pattern],
    ruleset: input.ruleset ?? [{ permission: "external_directory", pattern: "*", action: "ask" }],
    hardRuleset: input.hardRuleset,
  } satisfies Permission.AskInput
}

const YOLO_CONFIG: Partial<Config.Info> = { permission: { "*": { "*": "allow" } } }

// Fixed external directory used by the tests that need an allow rule in the
// project config (the config is written before the instance directory exists).
const explicitRoot = path.join(os.tmpdir(), "nocowboy-explicit-external")
const EXPLICIT_CONFIG: Partial<Config.Info> = {
  permission: { external_directory: { [path.join(explicitRoot, "*")]: "allow" } },
}

describe("blockWritesOutsideWorkingDirectories", () => {
  it.live("rejects a mutation outside the working directory by default", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const exit = yield* ask(writeRequest({ root: externalRoot(dir), access: "write" })).pipe(Effect.exit)
          expectFailure(exit, Permission.DeniedError)
          expect(yield* list()).toHaveLength(0)
        }),
      { git: true },
    ),
  )

  it.live("rejects a mutation outside the working directory under YOLO", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const exit = yield* ask(writeRequest({ root: externalRoot(dir), access: "write" })).pipe(Effect.exit)
          expectFailure(exit, Permission.DeniedError)
          expect(yield* list()).toHaveLength(0)
        }),
      { git: true, config: YOLO_CONFIG },
    ),
  )

  it.live("rejects a mutation outside the working directory with a wildcard session ruleset", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const exit = yield* ask(
            writeRequest({
              root: externalRoot(dir),
              access: "write",
              ruleset: [{ permission: "*", pattern: "*", action: "allow" }],
            }),
          ).pipe(Effect.exit)
          expectFailure(exit, Permission.DeniedError)
        }),
      { git: true },
    ),
  )

  it.live("permits a mutation outside the working directory with an explicit external allow", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const exit = yield* ask(writeRequest({ root: explicitRoot, access: "write" })).pipe(Effect.exit)
          expect(Exit.isSuccess(exit)).toBe(true)
          expect(yield* list()).toHaveLength(0)
        }),
      { git: true, config: EXPLICIT_CONFIG },
    ),
  )

  it.live("permits a mutation covered by a concrete per-file allow", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const root = externalRoot(dir)
          const file = path.join(root, "main.ts")
          const exit = yield* ask({
            ...writeRequest({ root, access: "write", filepath: file }),
            ruleset: [{ permission: "external_directory", pattern: file, action: "allow" }],
          }).pipe(Effect.exit)
          expect(Exit.isSuccess(exit)).toBe(true)
        }),
      { git: true },
    ),
  )

  it.live("hard external-directory veto still wins over an explicit external allow", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const exit = yield* ask(
            writeRequest({
              root: explicitRoot,
              access: "write",
              hardRuleset: [{ permission: "external_directory", pattern: "*", action: "deny" }],
            }),
          ).pipe(Effect.exit)
          expectFailure(exit, Permission.DeniedError)
        }),
      { git: true, config: EXPLICIT_CONFIG },
    ),
  )

  it.live("leaves external-directory reads untouched (YOLO still allows them)", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const exit = yield* ask(writeRequest({ root: externalRoot(dir) })).pipe(Effect.exit)
          expect(Exit.isSuccess(exit)).toBe(true)
        }),
      { git: true, config: YOLO_CONFIG },
    ),
  )

  it.live("keeps config-path protection under YOLO", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const pending = yield* ask({
            id: PermissionID.make("permission_write_outside_config_protected"),
            sessionID,
            permission: "edit",
            patterns: ["nocowboy.json"],
            metadata: { filepath: "nocowboy.json" },
            always: [],
            ruleset: [{ permission: "edit", pattern: "*", action: "allow" }],
          }).pipe(Effect.forkScoped)

          const requests = yield* waitForPending()
          expect(requests[0]).toMatchObject({
            id: PermissionID.make("permission_write_outside_config_protected"),
            metadata: { disableAlways: true },
          })
          yield* reply({ requestID: PermissionID.make("permission_write_outside_config_protected"), reply: "reject" })

          const exit = yield* Fiber.await(pending)
          expectFailure(exit, Permission.RejectedError)
        }),
      { git: true, config: YOLO_CONFIG },
    ),
  )
})

describe("Write tool working-directory boundary", () => {
  const base = {
    sessionID,
    messageID,
    callID: "call_write_inside",
    agent: "worker",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
  }

  // Drives the real Write tool through the real permission service: the tool's
  // context ask is wired straight into Permission.ask, exactly like
  // NoCowboySessionPrompt.askPermission does in production.
  const toolContext = (permission: Permission.Interface, ruleset: Permission.Ruleset, callID: string): Tool.Context => ({
    ...base,
    callID,
    ask: (req) =>
      permission
        .ask({
          ...req,
          sessionID,
          ruleset,
        })
        .pipe(Effect.orDie),
  })

  const write = (filePath: string, content: string, context: Tool.Context) =>
    Effect.gen(function* () {
      const tool = yield* WriteTool
      const info = yield* tool.init()
      return yield* info.execute({ filePath, content }, context)
    })

  it.live("rejects an external file under YOLO through the Write tool", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          const external = path.join(externalRoot(dir), "outside.txt")
          // A fully permissive agent ruleset on top of the YOLO config: the
          // hard boundary must win over both.
          const exit = yield* write(
            external,
            "outside",
            toolContext(permission, [{ permission: "*", pattern: "*", action: "allow" }], "call_write_outside_yolo"),
          ).pipe(Effect.exit)

          expectFailure(exit, Permission.DeniedError)
          expect(yield* Effect.promise(() => Bun.file(external).exists())).toBe(false)
        }),
      { git: true, config: YOLO_CONFIG },
    ),
  )

  it.live("writes an external file covered by an explicit allow through the Write tool", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          const external = path.join(explicitRoot, "allowed.txt")
          yield* Effect.promise(() => fs.rm(external, { force: true }))
          const result = yield* write(
            external,
            "allowed",
            toolContext(permission, [{ permission: "edit", pattern: "*", action: "allow" }], "call_write_outside_allowed"),
          )

          expect(result.output).toContain("Wrote file successfully")
          expect(yield* Effect.promise(() => fs.readFile(external, "utf-8"))).toBe("allowed")
          yield* Effect.promise(() => fs.rm(external, { force: true }))
        }),
      { git: true, config: EXPLICIT_CONFIG },
    ),
  )

  it.instance("still writes inside the working directory", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const permission = yield* Permission.Service
      const tool = yield* WriteTool
      const info = yield* tool.init()
      const file = path.join(test.directory, "inside.txt")
      const asks: Array<{ permission: string }> = []

      const context: Tool.Context = {
        ...base,
        ask: (req) =>
          Effect.sync(() => {
            asks.push(req)
          }).pipe(
            Effect.flatMap(() =>
              permission.ask({
                ...req,
                sessionID,
                ruleset: [{ permission: "edit", pattern: "*", action: "allow" }],
              }),
            ),
            Effect.orDie,
          ),
      }

      const result = yield* info.execute({ filePath: file, content: "inside" }, context)

      expect(result.output).toContain("Wrote file successfully")
      expect(asks.some((req) => req.permission === "external_directory")).toBe(false)
      expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("inside")
    }),
  )
})
