//
// nocowboy_change — attach handshake and bounded reconnect.
//
// Incident 2026-11-04: the TUI held seven ESTABLISHED sockets to a port owned by
// a different `serve` process (started in another project, running an older
// build). The SSE client reconnected forever with no proof that the server knew
// this session or spoke this build. A foreign server could therefore hold an
// established socket indefinitely.
//
// Attaching now proves two things before consuming events:
//  1. the server answers the build handshake with the same build id (and is not
//     running a replaced-on-disk executable), and
//  2. it accepts this session's event stream (a 404 is retried a bounded number
//     of times, then treated as permanent).
// Every retry is capped by attempts and backoff; a permanent failure stops the
// loop, releases the socket, and surfaces one clear error.
//
import { BuildIdentity, type ServerIdentity } from "@/nocowboy/build-identity"

export type AttachFailure =
  | { kind: "http"; status: number; message: string }
  | { kind: "transport"; message: string }
  | { kind: "build"; message: string }
  | { kind: "identity"; message: string }

export interface Bounds {
  initial: number
  max: number
  maxAttempts: number
  /** Repeated 404s tolerated before the server is considered foreign. */
  notFoundAttempts: number
}

export const DEFAULT_BOUNDS: Bounds = {
  initial: 1_000,
  max: 30_000,
  maxAttempts: 6,
  notFoundAttempts: 2,
}

export type Decision = { action: "retry"; delayMs: number } | { action: "stop"; permanent: true; reason: string }

function backoff(attempt: number, bounds: Bounds): number {
  return Math.min(bounds.initial * 2 ** Math.max(0, attempt - 1), bounds.max)
}

export function classify(error: unknown): AttachFailure {
  const message = error instanceof Error ? error.message : String(error)
  const status = /SSE failed:\s*(\d{3})/.exec(message)?.[1] ?? /\bstatus(?:Code)?[:=\s]+(\d{3})\b/i.exec(message)?.[1]
  if (status) return { kind: "http", status: Number(status), message }
  return { kind: "transport", message }
}

/** Pure retry policy. Permanent HTTP codes and build skew never retry. */
export function decide(input: {
  failure: AttachFailure
  attempt: number
  bounds?: Partial<Bounds>
  /** True once this client has successfully attached at least once. */
  connected?: boolean
}): Decision {
  const bounds = { ...DEFAULT_BOUNDS, ...input.bounds }
  const { failure } = input
  if (failure.kind === "build" || failure.kind === "identity") {
    return { action: "stop", permanent: true, reason: failure.message }
  }
  if (failure.kind === "http") {
    // 404 means "this server does not know the session". A transient startup
    // race is possible, so tolerate a couple, then treat it as foreign.
    if (failure.status === 404 && input.attempt >= bounds.notFoundAttempts) {
      return {
        action: "stop",
        permanent: true,
        reason: `the server does not know this session (HTTP 404 after ${input.attempt} attempts): ${failure.message}`,
      }
    }
    if (failure.status !== 404 && failure.status !== 408 && failure.status !== 429 && failure.status < 500) {
      return { action: "stop", permanent: true, reason: `the server rejected the attach (HTTP ${failure.status}): ${failure.message}` }
    }
  }
  // A transport failure after a successful attach is a server restart,
  // not a bad URL: a TUI that was already attached must wait for it instead of
  // tearing down its reconnect loop.
  if (input.connected && failure.kind === "transport") {
    return { action: "retry", delayMs: bounds.max }
  }
  if (input.attempt >= bounds.maxAttempts) {
    return {
      action: "stop",
      permanent: true,
      reason: `gave up attaching after ${input.attempt} attempts: ${failure.message}`,
    }
  }
  return { action: "retry", delayMs: backoff(input.attempt, bounds) }
}

export type ProbeResult =
  | { ok: true; identity: ServerIdentity }
  | { ok: false; failure: AttachFailure }

/** Ask the server for its identity and prove it matches this client's build. */
export async function probe(input: {
  url: string
  headers?: RequestInit["headers"]
  fetch?: typeof fetch
  timeoutMs?: number
}): Promise<ProbeResult> {
  const doFetch = input.fetch ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 3_000)
  try {
    const response = await doFetch(`${input.url.replace(/\/$/, "")}/global/health`, {
      headers: input.headers,
      signal: controller.signal,
    })
    if (!response.ok) {
      return {
        ok: false,
        failure: { kind: "http", status: response.status, message: `health check failed with HTTP ${response.status}` },
      }
    }
    const body = (await response.json()) as Partial<ServerIdentity> & { healthy?: boolean }
    if (body.healthy !== true) {
      return { ok: false, failure: { kind: "identity", message: "the server health response is not healthy" } }
    }
    if (body.executableReplaced) {
      return {
        ok: false,
        failure: {
          kind: "identity",
          message:
            "the server is executing an executable that was replaced on disk; restart it before attaching so a stale state machine cannot mutate the roadmap",
        },
      }
    }
    const compared = BuildIdentity.mismatch(body, BuildIdentity.id())
    if (compared.mismatch) {
      return {
        ok: false,
        failure: {
          kind: "build",
          message: `${compared.reason ?? "build mismatch"}; refusing to attach to a server from another build`,
        },
      }
    }
    return { ok: true, identity: body as ServerIdentity }
  } catch (error) {
    return { ok: false, failure: classify(error) }
  } finally {
    clearTimeout(timer)
  }
}

export type StreamResult = { attempts: number; stopped: boolean; reason?: string; connected: boolean }

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(finish, ms)
    function finish() {
      clearTimeout(timer)
      signal?.removeEventListener("abort", finish)
      resolve()
    }
    signal?.addEventListener("abort", finish, { once: true })
  })
}

/**
 * One event stream at a time, bounded retries, one surfaced error.
 *
 * `connect` must return an async iterable of events. The loop never opens a
 * second stream while the first is still being consumed, so a foreign server
 * cannot accumulate sockets from this client.
 */
export async function attachWithRetry<T>(input: {
  probe: () => Promise<ProbeResult>
  connect: () => Promise<AsyncIterable<T>>
  onEvent: (event: T) => void
  onError: (message: string, permanent: boolean) => void
  signal?: AbortSignal
  bounds?: Partial<Bounds>
  log?: { info: (message: string, data?: Record<string, unknown>) => void }
}): Promise<StreamResult> {
  const bounds = { ...DEFAULT_BOUNDS, ...input.bounds }
  let attempt = 0
  let connected = false
  while (!input.signal?.aborted) {
    attempt += 1
    input.log?.info("attach attempt", { attempt, maxAttempts: bounds.maxAttempts })
    const handshake = await input.probe()
    if (!handshake.ok) {
      const decision = decide({ failure: handshake.failure, attempt, bounds })
      input.log?.info("attach handshake failed", { attempt, failure: handshake.failure.kind, action: decision.action })
      if (decision.action === "stop") {
        input.onError(decision.reason, true)
        return { attempts: attempt, stopped: true, reason: decision.reason, connected }
      }
      await sleep(decision.delayMs, input.signal)
      continue
    }

    input.log?.info("attach handshake ok", {
      attempt,
      buildId: handshake.identity.buildId,
      executableReplaced: handshake.identity.executableReplaced ?? false,
    })

    let failure: AttachFailure | undefined
    try {
      const stream = await input.connect()
      connected = true
      // A connection that opened resets the burst counter: the retry budget is
      // for attach failures, not for normal long-lived disconnects.
      attempt = 0
      for await (const event of stream) {
        if (input.signal?.aborted) break
        input.onEvent(event)
      }
      input.log?.info("attach stream closed", { ok: true })
    } catch (error) {
      failure = classify(error)
      input.log?.info("attach stream failed", { failure: failure.kind, message: failure.message })
    }

    if (input.signal?.aborted) break
    if (!failure) {
      // Normal end-of-stream: reconnect with attempt 0 (bounded by maxAttempts
      // only when the next handshake fails).
      attempt += 1
      const retry = decide({ failure: { kind: "transport", message: "event stream ended" }, attempt, bounds })
      if (retry.action === "stop") {
        input.onError(retry.reason, true)
        return { attempts: attempt, stopped: true, reason: retry.reason, connected }
      }
      await sleep(retry.delayMs, input.signal)
      continue
    }
    const decision = decide({ failure, attempt, bounds, connected })
    if (decision.action === "stop") {
      input.onError(decision.reason, true)
      return { attempts: attempt, stopped: true, reason: decision.reason, connected }
    }
    // Transient failures are logged by the caller; surfacing one toast per
    // retry would spam the UI. Only the terminal error reaches onError.
    await sleep(decision.delayMs, input.signal)
  }
  return { attempts: attempt, stopped: false, connected }
}

export const AttachRetry = { classify, decide, probe, attachWithRetry, DEFAULT_BOUNDS }
