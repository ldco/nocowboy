import { Effect } from "effect"
import { Server } from "../../server/server"
import { ServerAuth } from "../../server/auth"
import { effectCmd } from "../effect-cmd"
import { withNetworkOptions, resolveNetworkOptions } from "../network"
import { InstanceRuntime } from "../../project/instance-runtime"
import { Sessions } from "../../nocowboy-sessions/sessions" // nocowboy_change - T0.7 shutdown drain
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build identity handshake
import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "server" })

/**
 * Even with the retirement path in place, a drain can hang under IO thrash
 * (the 2026-11-04 incident). After this deadline the server exits regardless:
 * a bounded process is the whole point.
 */
const SHUTDOWN_DEADLINE_MS = 30_000

export const ServeCommand = effectCmd({
  command: "serve",
  builder: (yargs) => withNetworkOptions(yargs),
  describe: "starts a headless nocowboy server",
  // Server loads instances per-request via x-nocowboy-directory header — no
  // need for an ambient project InstanceContext at startup.
  instance: false,
  handler: Effect.fn("Cli.serve")(function* (args) {
    const opts = yield* resolveNetworkOptions(args)
    if (!ServerAuth.resolvePassword() && ServerAuth.isLoopbackHostname(opts.hostname)) {
      console.log("Warning: NOCOWBOY_SERVER_PASSWORD is not set; server is reachable from this machine only.")
    }
    const server = yield* Effect.promise(() => Server.listen(opts))
    // The log must record which build owns the port: the 2026-11-04 incident
    // could only be reconstructed from /proc because startup never said.
    log.info("server listening", {
      pid: process.pid,
      hostname: server.hostname,
      port: server.port,
      buildId: BuildIdentity.id(),
      buildTime: BuildIdentity.timestamp(),
      buildKind: BuildIdentity.kind(),
      executable: process.execPath,
    })
    console.log(`nocowboy server listening on http://${server.hostname}:${server.port}`)

    // yield* Effect.never
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          let exiting = false
          const shutdown = async () => {
            if (exiting) return
            exiting = true
            const deadline = setTimeout(() => {
              log.error("shutdown exceeded the deadline; exiting anyway", { deadlineMs: SHUTDOWN_DEADLINE_MS })
              process.exit(1)
            }, SHUTDOWN_DEADLINE_MS)
            deadline.unref?.()
            try {
              // nocowboy_change - flush pending session ingest before tearing instances down
              await Sessions.drainIngestForShutdown()
              await InstanceRuntime.disposeAllInstances()
              await server.stop(true)
            } catch (err) {
              log.error("shutdown failed", { err })
            } finally {
              clearTimeout(deadline)
              resolve()
            }
          }
          process.once("SIGTERM", () => void shutdown())
          process.once("SIGINT", () => void shutdown())
          process.once("SIGHUP", () => void shutdown())

        }),
    )
  }),
})
