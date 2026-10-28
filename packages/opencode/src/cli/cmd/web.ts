import { Effect } from "effect"
import { Server } from "../../server/server"
import { ServerAuth } from "../../server/auth"
import { UI } from "../ui"
import { effectCmd } from "../effect-cmd"
import { withNetworkOptions, resolveNetworkOptions } from "../network"
import { InstanceRuntime } from "../../project/instance-runtime"
import { Sessions } from "../../nocowboy-sessions/sessions" // nocowboy_change - T0.7 shutdown drain
import { planAccess, formatAccess, probeTailscale } from "../web-access"
import open from "open"
import { networkInterfaces } from "os"

function getNetworkIPs() {
  const nets = networkInterfaces()
  const results: string[] = []

  for (const name of Object.keys(nets)) {
    const net = nets[name]
    if (!net) continue

    for (const netInfo of net) {
      // Skip internal and non-IPv4 addresses
      if (netInfo.internal || netInfo.family !== "IPv4") continue

      // Skip Docker bridge networks (typically 172.x.x.x)
      if (netInfo.address.startsWith("172.")) continue

      results.push(netInfo.address)
    }
  }

  return results
}

export const WebCommand = effectCmd({
  command: "web",
  builder: (yargs) =>
    withNetworkOptions(yargs).option("qr", {
      type: "boolean" as const,
      describe: "print a QR code for the phone access URL",
      default: false,
    }),
  describe: "start nocowboy server and open web interface",
  // Server loads instances per-request via x-nocowboy-directory header — no
  // ambient project InstanceContext needed at startup.
  instance: false,
  handler: Effect.fn("Cli.web")(function* (args) {
    const opts = yield* resolveNetworkOptions(args)
    const password = ServerAuth.resolvePassword()
    if (!password && ServerAuth.isLoopbackHostname(opts.hostname)) {
      UI.println(
        UI.Style.TEXT_WARNING_BOLD + "!  NOCOWBOY_SERVER_PASSWORD is not set; server is reachable from this machine only.",
      )
    }
    const server = yield* Effect.promise(() => Server.listen(opts))
    UI.empty()
    UI.println(UI.logo("  "))
    UI.empty()

    // Injectable/probe-failure-safe: no Tailscale simply means the LAN fallback.
    const tailnet = yield* Effect.promise(() => probeTailscale())
    const plan = planAccess({
      hostname: opts.hostname,
      port: server.port,
      lanAddresses: getNetworkIPs(),
      tailnet,
      passwordSet: Boolean(password),
    })

    for (const line of formatAccess(plan, {
      qr: args.qr,
      mdns: opts.mdns ? `${opts.mdnsDomain}:${server.port}` : undefined,
    })) {
      if (line.tone === "warning") {
        UI.println(UI.Style.TEXT_WARNING_BOLD + "!  " + line.text)
      } else if (line.tone === "label" && line.label) {
        UI.println(UI.Style.TEXT_INFO_BOLD + "  " + line.label + ": ", UI.Style.TEXT_NORMAL, line.text)
      } else {
        UI.println(line.text)
      }
    }

    // 0.0.0.0 is not a browsable address; a specific bind is its own URL.
    open(plan.boundUrl ?? plan.localUrl).catch(() => {})

    yield* Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          const shutdown = async () => {
            try {
              // nocowboy_change - flush pending session ingest before tearing instances down (T0.7)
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
