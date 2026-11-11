import { Cause, Context, Effect, Layer, Option } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { Sessions } from "@/nocowboy-sessions/sessions"
import * as Log from "@nocowboy/core/util/log"
import { Global } from "@nocowboy/core/global"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import path from "node:path"
import { Bus } from "@/bus"
import { SessionExport } from "@/nocowboy/session-export"
import { createWorkspaceProvider } from "@/nocowboy/session-export/workspace-provider"
import { Instance } from "@/nocowboy/instance"
import { Identity } from "@nocowboy/telemetry"
import { ensureNutausikRunning } from "@/nocowboy/nutausik-auto-wire"
import { WebPush } from "@/nocowboy/webpush"
import { BackgroundJob } from "@/background/job"

const log = Log.create({ service: "kilocode-bootstrap" })

export namespace NocowboyBootstrap {
  export interface Interface {
    readonly init: () => Effect.Effect<void, unknown>
  }

  export class Service extends Context.Service<Service, Interface>()("@nocowboy/Bootstrap") {}

  export const layer = Layer.effect(
    Service,
    Effect.gen(function* () {
      const sessions = yield* Sessions.Service
      const background = Option.getOrUndefined(yield* Effect.serviceOption(BackgroundJob.Service))

      const init = Effect.fn("NocowboyBootstrap.init")(function* () {
        // Debug-only phase timing: names every bootstrap step that can hold the
        // instance, so a silent boot pause is attributed instead of guessed.
        const phase = (name: string, started: number) => log.debug("phase", { name, duration: Date.now() - started })
        {
          const started = Date.now()
          yield* sessions.init()
          phase("sessions", started)
        }
        // Scheduled goals/commands. Exactly-once is
        // enforced by the scheduler's cross-process lock, so every process may
        // run this loop. A missing scheduler module is reported, never ignored.
        {
          const started = Date.now()
          yield* Effect.promise(() => import("@/nocowboy/scheduler/loop")).pipe(
            Effect.flatMap((scheduler) => scheduler.startOnce(background)),
            Effect.catchCause((cause) =>
              Effect.sync(() => log.warn("scheduler bootstrap failed", { err: Cause.squash(cause) })),
            ),
          )
          phase("scheduler", started)
        }
        // Web Push listens on the process-wide GlobalBus, so one subscriber per
        // server process covers every project and survives a client-less boot.
        {
          const started = Date.now()
          yield* Effect.sync(() => WebPush.init())
          phase("webpush", started)
        }
        // Start the NUTAUSIK proxy before MCP state is built. MCP connects to
        // http://127.0.0.1:9210 at instance start; if the proxy is not listening
        // yet the client fails once and never retries, leaving the session
        // without nutausik_* tools ("Unable to connect. Is the computer able to
        // access the url?"). Awaited so the port answers before bootstrap ends.
        {
          const started = Date.now()
          yield* EffectBridge.fromPromise(() => ensureNutausikRunning()).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => log.warn("nutausik bootstrap failed", { err: Cause.squash(cause) })),
            ),
          )
          phase("nutausik", started)
        }
        {
          const started = Date.now()
          yield* Effect.gen(function* () {
            const anon = yield* EffectBridge.fromPromise(() =>
              Identity.getMachineId().catch((err) => {
                log.warn("session export identity failed", { err })
                return undefined
              }),
            )
            SessionExport.init({
              agentVersion: InstallationVersion,
              anonId: anon,
              dbPath: path.join(Global.Path.data, "session-export.db"),
              workspaceKey: Instance.directory,
              subscribeAll: (cb) => Bus.subscribeAll(cb),
              snapshotProvider: createWorkspaceProvider({
                root: Instance.directory,
                statePath: path.join(Global.Path.data, "session-export-workspace.json"),
              }),
            })
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => log.warn("session export bootstrap failed", { err: Cause.squash(cause) })),
            ),
          )
          phase("session-export", started)
        }
        {
          const started = Date.now()
          yield* EffectBridge.fromPromise(async () => {
            const mod = await import("@/nocowboy/indexing")
            await mod.KiloIndexing.init()
            phase("indexing", started)
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => log.warn("indexing bootstrap failed", { err: Cause.squash(cause) })),
            ),
            Effect.forkDetach,
          )
        }
      })

      return Service.of({ init })
    }),
  )

  // Lazy on purpose: Sessions pulls NoCowboySession, whose import chain can
  // reach this module through project/bootstrap. Reading Sessions.defaultLayer
  // at module evaluation time then sees a half-initialised namespace
  // (TypeError: undefined is not an object). Layer.suspend defers the read to
  // layer-build time, after every module has finished (2026-11-11).
  export const defaultLayer = Layer.suspend(() => layer.pipe(Layer.provide(Sessions.defaultLayer)))
}
