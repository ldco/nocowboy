import { Effect } from "effect"
import { Server } from "../../server/server"
import { ServerAuth } from "../../server/auth"
import { effectCmd } from "../effect-cmd"
import { withNetworkOptions, resolveNetworkOptions } from "../network"
import { InstanceRuntime } from "../../project/instance-runtime"
import { Sessions } from "../../nocowboy-sessions/sessions" // nocowboy_change - T0.7 shutdown drain
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build identity handshake
import * as Log from "@nocowboy/core/util/log"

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
    Log.create({ service: "server" }).info("server listening", {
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
          const shutdown = async () => {
            try {
              // nocowboy_change - flush pending session ingest before tearing instances down
              await Sessions.drainIngestForShutdown()
              await InstanceRuntime.disposeAllInstances()
              await server.stop(true)
            } finally {
              resolve()
            }
          }
          process.once("SIGTERM", shutdown)
          process.once("SIGINT", shutdown)
          process.once("SIGHUP", shutdown)
        }),
    )
  }),
})
