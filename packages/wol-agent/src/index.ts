#!/usr/bin/env bun
import { createHash, timingSafeEqual } from "node:crypto"
import { createSocket } from "node:dgram"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { fileURLToPath } from "node:url"
import { buildMagicPacket, formatMac, isIpv4, parseMac } from "./packet"

/** One wake per 30 seconds, mirroring the PWA's client-side cooldown. */
export const WAKE_COOLDOWN_MS = 30_000

export const DEFAULT_UDP_PORT = 9
export const DEFAULT_LISTEN_PORT = 4098
export const DEFAULT_LISTEN_HOST = "0.0.0.0"
const MIN_SECRET_LENGTH = 16

export type WolConfig = {
  /** Shared secret the client sends as `Authorization: Bearer <secret>`. */
  readonly secret: string
  /** Normalised `aa:bb:cc:dd:ee:ff`. */
  readonly mac: string
  /** IPv4 broadcast address the packet is sent to. */
  readonly broadcast: string
  /** UDP destination port (usually 9). */
  readonly port: number
  readonly listenPort: number
  readonly listenHost: string
  /** Origin allowed to call `/wake` from a browser (`*` by default). */
  readonly allowedOrigin: string
  readonly cooldownMs: number
}

export class WolConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "WolConfigError"
  }
}

function parsePort(raw: string | undefined, name: string, fallback: number, problems: string[]): number {
  if (raw === undefined || raw === "") return fallback
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    problems.push(`${name} must be a TCP/UDP port between 1 and 65535 (got ${JSON.stringify(raw)})`)
    return fallback
  }
  return Number(raw)
}

/**
 * Reads the whole configuration from the environment and refuses to start with
 * an actionable message naming every problem at once. The returned object is
 * frozen: MAC and broadcast can never change while the process runs.
 */
export function configFromEnv(env: Record<string, string | undefined> = process.env): WolConfig {
  const problems: string[] = []

  const secret = env.WOL_AGENT_SECRET
  if (!secret) {
    problems.push(
      'WOL_AGENT_SECRET is missing: set it to a shared secret of at least 16 characters (the PWA sends it as "Authorization: Bearer <secret>")',
    )
  } else if (secret.trim().length < MIN_SECRET_LENGTH) {
    problems.push(`WOL_AGENT_SECRET must be at least ${MIN_SECRET_LENGTH} non-space characters long`)
  }

  const rawMac = env.WOL_AGENT_MAC?.trim()
  let mac: string | undefined
  if (!rawMac) {
    problems.push("WOL_AGENT_MAC is missing: set it to the workstation NIC MAC, e.g. aa:bb:cc:dd:ee:ff")
  } else {
    try {
      mac = formatMac(parseMac(rawMac))
    } catch {
      problems.push(`WOL_AGENT_MAC is not a MAC address: ${JSON.stringify(rawMac)} (expected aa:bb:cc:dd:ee:ff)`)
    }
  }

  const broadcast = env.WOL_AGENT_BROADCAST?.trim()
  if (!broadcast) {
    problems.push("WOL_AGENT_BROADCAST is missing: set it to the IPv4 broadcast address, e.g. 192.168.1.255")
  } else if (!isIpv4(broadcast) || broadcast === "0.0.0.0") {
    problems.push(`WOL_AGENT_BROADCAST is not a usable IPv4 address: ${JSON.stringify(broadcast)}`)
  }

  const port = parsePort(env.WOL_AGENT_PORT, "WOL_AGENT_PORT", DEFAULT_UDP_PORT, problems)
  const listenPort = parsePort(env.WOL_AGENT_LISTEN_PORT, "WOL_AGENT_LISTEN_PORT", DEFAULT_LISTEN_PORT, problems)
  const listenHost = env.WOL_AGENT_LISTEN_HOST?.trim() || DEFAULT_LISTEN_HOST
  const allowedOrigin = env.WOL_AGENT_ALLOWED_ORIGIN?.trim() || "*"

  if (problems.length > 0) {
    throw new WolConfigError(
      [
        "wake-on-lan agent is misconfigured:",
        ...problems.map((problem) => `  - ${problem}`),
        "",
        "Example:",
        `  WOL_AGENT_SECRET=<16+ chars> WOL_AGENT_MAC=aa:bb:cc:dd:ee:ff WOL_AGENT_BROADCAST=192.168.1.255 bun run --cwd packages/wol-agent start`,
      ].join("\n"),
    )
  }

  return Object.freeze({
    secret: secret!,
    mac: mac!,
    broadcast: broadcast!,
    port,
    listenPort,
    listenHost,
    allowedOrigin,
    cooldownMs: WAKE_COOLDOWN_MS,
  })
}

/** Compares two secrets without leaking their length or first differing byte. */
export function constantTimeEqual(left: string, right: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest()
  return timingSafeEqual(digest(left), digest(right))
}

export type WakeSender = (packet: Uint8Array, address: string, port: number) => Promise<void>

/** Sends exactly one UDP broadcast packet through a fresh socket. */
export function createUdpSender(): WakeSender {
  return (packet, address, port) =>
    new Promise<void>((resolve, reject) => {
      const socket = createSocket("udp4")
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        try {
          socket.close()
        } catch {
          // The socket may already be closed after a send error.
        }
        if (error) reject(error)
        else resolve()
      }
      socket.once("error", (error) => finish(error))
      socket.bind(() => {
        try {
          socket.setBroadcast(true)
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
          return
        }
        socket.send(packet, port, address, (error) => finish(error ?? undefined))
      })
    })
}

export type WakeServerOptions = {
  config: WolConfig
  /** Defaults to a real UDP broadcast; tests inject a recorder. */
  send?: WakeSender
  /** Defaults to `Date.now`; tests inject a clock instead of sleeping. */
  now?: () => number
}

export type WakeServer = {
  readonly config: WolConfig
  listen(overrides?: { port?: number; host?: string }): Promise<{ host: string; port: number }>
  close(): Promise<void>
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    ...headers,
  })
  response.end(payload)
}

function bearerToken(header: string | undefined): string {
  if (!header) return ""
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1] ?? ""
}

/**
 * Authenticated `POST /wake`: the request can never choose the MAC, the
 * broadcast address or the packet bytes. The body is drained and ignored.
 */
export function createWakeServer(options: WakeServerOptions): WakeServer {
  const config = options.config
  const send = options.send ?? createUdpSender()
  const now = options.now ?? (() => Date.now())
  // Derived once from immutable config; no request data reaches this buffer.
  const packet = buildMagicPacket(config.mac)
  const cors = {
    "access-control-allow-origin": config.allowedOrigin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
  }
  let lastWakeAt: number | undefined
  let httpServer: ReturnType<typeof createServer> | undefined

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Never read the body, but consume it so the connection is not left hanging.
    request.resume()

    const pathname = new URL(request.url ?? "/", "http://localhost").pathname
    if (pathname !== "/wake") {
      sendJson(response, 404, { error: "not found" })
      return
    }
    if (request.method === "OPTIONS") {
      // Preflight cannot carry the bearer token, so it is answered before auth.
      response.writeHead(204, cors)
      response.end()
      return
    }
    if (request.method !== "POST") {
      sendJson(response, 405, { error: "method not allowed" }, { ...cors, allow: "POST" })
      return
    }
    if (!constantTimeEqual(bearerToken(request.headers.authorization), config.secret)) {
      sendJson(response, 401, { error: "unauthorized" }, { ...cors, "www-authenticate": "Bearer" })
      return
    }

    if (lastWakeAt !== undefined) {
      const remaining = config.cooldownMs - (now() - lastWakeAt)
      if (remaining > 0) {
        const retryAfterSeconds = Math.ceil(remaining / 1000)
        sendJson(
          response,
          429,
          { error: "rate limited", retryAfterSeconds },
          { ...cors, "retry-after": String(retryAfterSeconds) },
        )
        return
      }
    }

    try {
      await send(packet, config.broadcast, config.port)
    } catch (error) {
      console.error("wake-on-lan: UDP broadcast failed:", error)
      sendJson(response, 502, { error: "wake failed" }, cors)
      return
    }

    lastWakeAt = now()
    sendJson(response, 200, { sent: true }, cors)
  }

  return {
    config,
    listen(overrides = {}) {
      const port = overrides.port ?? config.listenPort
      const host = overrides.host ?? config.listenHost
      httpServer = createServer((request, response) => {
        void handle(request, response).catch((error) => {
          console.error("wake-on-lan: request failed:", error)
          if (!response.headersSent) sendJson(response, 500, { error: "internal error" })
        })
      })
      return new Promise((resolve, reject) => {
        httpServer!.once("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "EADDRINUSE") {
            reject(new WolConfigError(`wake-on-lan agent cannot listen on ${host}:${port}: address already in use`))
            return
          }
          reject(error)
        })
        httpServer!.listen(port, host, () => {
          const address = httpServer!.address()
          if (!address || typeof address === "string") {
            reject(new Error(`wake-on-lan agent failed to bind ${host}:${port}`))
            return
          }
          resolve({ host, port: address.port })
        })
      })
    },
    close() {
      const server = httpServer
      httpServer = undefined
      if (!server) return Promise.resolve()
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return fileURLToPath(import.meta.url) === entry
  } catch {
    return false
  }
}

async function main(): Promise<void> {
  const config = configFromEnv()
  const server = createWakeServer({ config })
  const address = await server.listen({ port: config.listenPort, host: config.listenHost })
  console.log(`wake-on-lan agent listening on http://${address.host}:${address.port}`)
  console.log(`  POST /wake → magic packet for ${config.mac} via ${config.broadcast}:${config.port}`)
  console.log(`  rate limit: one wake per ${config.cooldownMs / 1000}s`)

  const shutdown = () => {
    void server.close().then(() => process.exit(0))
  }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
}

if (isEntryPoint()) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
