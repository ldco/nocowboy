export * as ServerAuth from "./auth"

import { createHash, timingSafeEqual } from "node:crypto"
import { ConfigService } from "@/effect/config-service"
import { Flag } from "@nocowboy/core/flag/flag"
import { Config as EffectConfig, Context, Option, Redacted } from "effect"

export type Credentials = {
  password?: string
  username?: string
}

export type DecodedCredentials = {
  readonly username: string
  readonly password: Redacted.Redacted
}

export class Config extends ConfigService.Service<Config>()("@nocowboy/ServerAuthConfig", {
  password: EffectConfig.string("NOCOWBOY_SERVER_PASSWORD").pipe(EffectConfig.option),
  username: EffectConfig.string("NOCOWBOY_SERVER_USERNAME").pipe(EffectConfig.withDefault("nocowboy")),
}) {}

export type Info = Context.Service.Shape<typeof Config>

export function required(config: Info) {
  return Option.isSome(config.password) && config.password.value !== ""
}

/**
 * Compare two secrets without leaking their contents or length through timing.
 *
 * Hashing first keeps the buffers a fixed size, so `timingSafeEqual` never has
 * to early-return on a length mismatch and an attacker cannot learn the secret
 * length from how long a rejection takes.
 */
export function secureCompare(left: string, right: string) {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest()
  return timingSafeEqual(digest(left), digest(right))
}

export function authorized(credentials: DecodedCredentials, config: Info) {
  if (!Option.isSome(config.password)) return false
  // Evaluate both comparisons so a wrong username does not skip the password
  // check and leak the username's correctness through timing.
  const username = secureCompare(credentials.username, config.username)
  const password = secureCompare(Redacted.value(credentials.password), config.password.value)
  return username && password
}

export function header(credentials?: Credentials) {
  const password = credentials?.password ?? Flag.NOCOWBOY_SERVER_PASSWORD
  if (!password) return undefined

  const username = credentials?.username ?? Flag.NOCOWBOY_SERVER_USERNAME ?? "nocowboy"
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

export function headers(credentials?: Credentials) {
  const authorization = header(credentials)
  if (!authorization) return undefined
  return { Authorization: authorization }
}

/**
 * Resolve the password that will actually protect the server. Explicit listen
 * options win, then the process environment, then the CLI flag snapshot.
 */
export function resolvePassword(explicit?: string) {
  if (explicit) return explicit
  return process.env["NOCOWBOY_SERVER_PASSWORD"] || Flag.NOCOWBOY_SERVER_PASSWORD
}

function normalizeHostname(hostname: string) {
  let value = hostname.trim().toLowerCase()
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1)
  if (value.endsWith(".")) value = value.slice(0, -1)
  return value
}

/**
 * True for addresses that cannot be reached from another machine: localhost
 * names and the IPv4/IPv6 loopback ranges. Anything else (0.0.0.0, ::, a LAN
 * address, a public DNS name) is exposed to the network.
 */
export function isLoopbackHostname(hostname: string) {
  const value = normalizeHostname(hostname)
  if (value === "localhost" || value.endsWith(".localhost")) return true
  if (value === "::1" || value === "0:0:0:0:0:0:0:1") return true
  if (value.startsWith("::ffff:")) return isLoopbackHostname(value.slice("::ffff:".length))
  const ipv4 = /^127(?:\.\d{1,3}){1,3}$/.exec(value)
  if (!ipv4) return false
  return value.split(".").every((part) => Number(part) <= 255)
}

export class InsecureBindError extends Error {
  readonly hostname: string

  constructor(hostname: string) {
    super(
      `Refusing to listen on non-loopback hostname "${hostname}" without a password.\n` +
        "Anyone who can reach this port would get unauthenticated control of the server over plain HTTP.\n" +
        "Set NOCOWBOY_SERVER_PASSWORD or pass --allow-insecure to start anyway (insecure; prefer an SSH tunnel).",
    )
    this.name = "InsecureBindError"
    this.hostname = hostname
  }
}

/**
 * Refuse to expose an unauthenticated server on a network interface. Loopback
 * development stays password-optional; everything else needs either a password
 * or an explicit opt-in.
 */
export function assertSafeBind(input: { hostname: string; password?: string; allowInsecure?: boolean }) {
  if (input.allowInsecure) return
  if (input.password) return
  if (isLoopbackHostname(input.hostname)) return
  throw new InsecureBindError(input.hostname)
}

export function insecureStartupWarning(hostname: string, port?: number) {
  const address = port ? `${hostname}:${port}` : hostname
  const forwardPort = port ?? 4096
  return [
    `!  SECURITY WARNING: NoCowboy is listening on ${address} without a password.`,
    "   The connection is plain HTTP: anyone on the same network can read and change your files,",
    "   run commands and take over sessions. Do not use this on public Wi-Fi or the open internet.",
    "   For remote or mobile access, keep the server on 127.0.0.1 and forward it over an SSH tunnel:",
    `     ssh -L ${forwardPort}:127.0.0.1:${forwardPort} user@your-dev-machine`,
    `   then open http://127.0.0.1:${forwardPort} locally.`,
    "   Set NOCOWBOY_SERVER_PASSWORD to require Basic authentication instead.",
  ].join("\n")
}

export type AuthRateLimitOptions = {
  /** Failed attempts allowed inside the window before the client is blocked. */
  maxFailures?: number
  /** Sliding window for counting failures, in milliseconds. */
  windowMs?: number
  /** How long a blocked client has to wait, in milliseconds. */
  blockMs?: number
}

export type RateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number }

export const DEFAULT_AUTH_RATE_LIMIT = {
  maxFailures: 5,
  windowMs: 60_000,
  blockMs: 60_000,
} as const

export type AuthRateLimiter = {
  /** Check whether the client may attempt authentication right now. */
  check(key: string): RateLimitDecision
  /** Record a rejected attempt. The request that trips the limit is itself limited. */
  recordFailure(key: string): RateLimitDecision
  /** Successful authentication clears the client's history. */
  recordSuccess(key: string): void
  reset(): void
}

/**
 * In-memory rate limiter for failed authentication attempts. Keys are client
 * identifiers (normally the remote address) so one noisy client cannot lock
 * everyone else out.
 */
export function createAuthRateLimiter(options: AuthRateLimitOptions = {}): AuthRateLimiter {
  const maxFailures = Math.max(1, Math.floor(options.maxFailures ?? DEFAULT_AUTH_RATE_LIMIT.maxFailures))
  const windowMs = Math.max(1, options.windowMs ?? DEFAULT_AUTH_RATE_LIMIT.windowMs)
  const blockMs = Math.max(1, options.blockMs ?? DEFAULT_AUTH_RATE_LIMIT.blockMs)
  const failures = new Map<string, number[]>()
  const blockedUntil = new Map<string, number>()

  function blockFor(remainingMs: number): RateLimitDecision {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) }
  }

  function blocked(key: string, now: number): RateLimitDecision {
    const until = blockedUntil.get(key)
    if (until === undefined) return { allowed: true }
    if (until > now) return blockFor(until - now)
    blockedUntil.delete(key)
    failures.delete(key)
    return { allowed: true }
  }

  return {
    check(key) {
      return blocked(key, Date.now())
    },
    recordFailure(key) {
      const now = Date.now()
      const existing = blocked(key, now)
      if (!existing.allowed) return existing
      const recent = (failures.get(key) ?? []).filter((timestamp) => timestamp > now - windowMs)
      recent.push(now)
      if (recent.length >= maxFailures) {
        failures.delete(key)
        blockedUntil.set(key, now + blockMs)
        return blockFor(blockMs)
      }
      failures.set(key, recent)
      // Bound memory if a bot rotates through many source addresses.
      if (failures.size > 10_000) {
        for (const [candidate, timestamps] of failures) {
          if (timestamps.every((timestamp) => timestamp <= now - windowMs)) failures.delete(candidate)
        }
      }
      return { allowed: true }
    },
    recordSuccess(key) {
      failures.delete(key)
      blockedUntil.delete(key)
    },
    reset() {
      failures.clear()
      blockedUntil.clear()
    },
  }
}
