import { Plugin } from "../plugin"
import { Format } from "../format"
import { LSP } from "@/lsp/lsp"
import { File } from "../file"
import { Snapshot } from "../snapshot"
import * as Project from "./project"
import * as Vcs from "./vcs"
import { Bus } from "../bus"
import { InstanceState } from "@/effect/instance-state"
import { FileWatcher } from "@/file/watcher"
import { NocowboyBootstrap } from "@/nocowboy/bootstrap"
// import { ShareNext } from "@/share/share-next"
import { Effect, Layer } from "effect"
import { Config } from "@/config/config"
import { Service } from "./bootstrap-service"
import { Reference } from "@/reference/reference"
import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "bootstrap" })

export { Service } from "./bootstrap-service"
export type { Interface } from "./bootstrap-service"

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    // Yield each bootstrap dep at layer init so `run` itself has R = never.
    // InstanceStore imports only the lightweight tag from bootstrap-service.ts,
    // so it can depend on bootstrap without importing this implementation graph.
    const config = yield* Config.Service
    const file = yield* File.Service
    const fileWatcher = yield* FileWatcher.Service
    const format = yield* Format.Service
    const lsp = yield* LSP.Service
    const plugin = yield* Plugin.Service
    const project = yield* Project.Service
    const reference = yield* Reference.Service
    const kilocode = yield* NocowboyBootstrap.Service
    // const shareNext = yield* ShareNext.Service
    const snapshot = yield* Snapshot.Service
    const vcs = yield* Vcs.Service

    const run = Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      yield* Effect.logDebug("bootstrapping").pipe(Effect.annotateLogs("directory", ctx.directory))
      // everything depends on config so eager load it for nice traces
      {
        const started = Date.now()
        yield* config.get()
        log.debug("phase", { name: "config", duration: Date.now() - started })
      }
      // Plugin can mutate config so it has to be initialized before anything else.
      {
        const started = Date.now()
        yield* plugin.init()
        log.debug("phase", { name: "plugin", duration: Date.now() - started })
      }
      {
        const started = Date.now()
        yield* kilocode.init().pipe(Effect.catchCause((cause) => Effect.logWarning("kilocode init failed", { cause })))
        log.debug("phase", { name: "nocowboy", duration: Date.now() - started })
      }
      // Each service self-manages its own slow work via Effect.forkScoped against
      // its per-instance state scope. We just await materialization here.
      // Timing is debug-only: it exists to attribute a silent boot pause to the
      // service that caused it, not to report status in production logs.
      yield* Effect.forEach(
        [
          ["reference", reference],
          ["lsp", lsp],
          ["format", format],
          ["file", file],
          ["fileWatcher", fileWatcher],
          ["vcs", vcs],
          ["snapshot", snapshot],
          ["project", project],
        ] as const,
        ([name, s]) =>
          Effect.gen(function* () {
            const started = Date.now()
            yield* s.init().pipe(Effect.catchCause((cause) => Effect.logWarning("init failed", { cause })))
            log.debug("phase", { name, duration: Date.now() - started })
          }),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.withSpan("InstanceBootstrap.init"))
    }).pipe(Effect.withSpan("InstanceBootstrap"))

    return Service.of({ run })
  }),
)

export const defaultLayer: Layer.Layer<Service> = layer.pipe(
  Layer.provide([
    Bus.layer,
    Config.defaultLayer,
    File.defaultLayer,
    FileWatcher.defaultLayer,
    Format.defaultLayer,
    LSP.defaultLayer,
    Plugin.defaultLayer,
    Project.defaultLayer,
    Reference.defaultLayer,
    NocowboyBootstrap.defaultLayer,
    // ShareNext.defaultLayer,
    Snapshot.defaultLayer,
    Vcs.defaultLayer,
  ]),
) as never

export * as InstanceBootstrap from "./bootstrap"
