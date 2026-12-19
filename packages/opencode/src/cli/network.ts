import type { Argv, InferredOptionTypes } from "yargs"
import { Config } from "@/config/config"
import { Effect } from "effect"

const options = {
  port: {
    type: "number" as const,
    describe: "port to listen on",
    default: 0,
  },
  hostname: {
    type: "string" as const,
    describe: "hostname to listen on",
    default: "127.0.0.1",
  },
  mdns: {
    type: "boolean" as const,
    describe: "enable mDNS service discovery (defaults hostname to 0.0.0.0)",
    default: false,
  },
  "mdns-domain": {
    type: "string" as const,
    describe: "custom domain name for mDNS service (default: kilo.local)",
    default: "kilo.local",
  },
  cors: {
    type: "string" as const,
    array: true,
    describe: "additional domains to allow for CORS",
    default: [] as string[],
  },
  "allow-insecure": {
    type: "boolean" as const,
    describe: "allow listening on a non-loopback host without a password (insecure; prefer an SSH tunnel)",
    default: false,
  },
}

export type NetworkOptions = InferredOptionTypes<typeof options>

const flags = [
  ["port", "--port"],
  ["hostname", "--hostname"],
  ["mdns", "--mdns"],
  ["mdnsDomain", "--mdns-domain"],
  ["cors", "--cors"],
] as const
export type NetworkOption = (typeof flags)[number][0]

export function explicitNetworkOptions(argv = process.argv) {
  const index = argv.indexOf("--")
  const args = index === -1 ? argv : argv.slice(0, index)
  return flags.flatMap(([name, flag]) =>
    args.some((arg) => arg === flag || arg.startsWith(`${flag}=`) || (name === "mdns" && arg === "--no-mdns"))
      ? [name]
      : [],
  )
}

export function withNetworkOptions<T>(yargs: Argv<T>) {
  return yargs.options(options)
}
export const resolveNetworkOptions = Effect.fn("Cli.resolveNetworkOptions")(function* (args: NetworkOptions) {
  const config = yield* Config.Service.use((cfg) => cfg.getGlobal())
  return resolveNetworkOptionsNoConfig(args, config)
})

function resolveHostname(
  explicit: boolean,
  args: NetworkOptions,
  mdns: boolean,
  config?: Config.Info,
): string {
  if (explicit) return args.hostname
  if (mdns && !config?.server?.hostname) return "0.0.0.0"
  return config?.server?.hostname ?? args.hostname
}

export function resolveNetworkOptionsNoConfig(args: NetworkOptions, config?: Config.Info) {
  const explicit = explicitNetworkOptions()
  const portExplicitlySet = explicit.includes("port")
  const hostnameExplicitlySet = explicit.includes("hostname")
  const mdnsExplicitlySet = explicit.includes("mdns")
  const mdnsDomainExplicitlySet = explicit.includes("mdnsDomain")
  const mdns = mdnsExplicitlySet ? args.mdns : (config?.server?.mdns ?? args.mdns)
  const mdnsDomain = mdnsDomainExplicitlySet ? args["mdns-domain"] : (config?.server?.mdnsDomain ?? args["mdns-domain"])
  const port = portExplicitlySet ? args.port : (config?.server?.port ?? args.port)
  const hostname = resolveHostname(hostnameExplicitlySet, args, mdns, config)
  const configCors = config?.server?.cors ?? []
  const argsCors = Array.isArray(args.cors) ? args.cors : args.cors ? [args.cors] : []
  const cors = [...configCors, ...argsCors]
  const allowInsecure = args["allow-insecure"] ?? false

  return { hostname, port, mdns, mdnsDomain, cors, allowInsecure }
}
