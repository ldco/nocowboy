import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Provider } from "@/provider/provider"
import { Session } from "@/session/session"
import { SessionSummary } from "@/session/summary"
import { NoCowboySession } from "@/nocowboy/session"
import { SessionID } from "@/session/schema"
import { ModelID, ProviderID } from "@/provider/schema"
import { MessageV2 } from "@/session/message-v2"
import { Storage } from "@/storage/storage"
import * as Log from "@nocowboy/core/util/log"
import { Auth } from "@/auth"
import { makeRuntime } from "@/effect/run-service"
import { IngestQueue } from "@/nocowboy-sessions/ingest-queue"
import { clearInFlightCache, withInFlightCache } from "@/nocowboy-sessions/inflight-cache"
import type * as SDK from "@nocowboy/sdk/v2"
import z from "zod"
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { Config } from "@/config/config"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { Instance } from "@/nocowboy/instance"
import { Vcs } from "@/project/vcs"
import simpleGit from "simple-git"
import { RemoteWS } from "@/nocowboy-sessions/remote-ws"
import { Gateway } from "@/nocowboy-sessions/gateway"
import { RemoteSender } from "@/nocowboy-sessions/remote-sender"
import { SessionStatus } from "@/session/status"
import { Telemetry } from "@nocowboy/telemetry"
import { Question } from "@/question"
import { Permission } from "@/permission"
import { withTimeout } from "@/util/timeout"
import { Snapshot } from "@/snapshot"
import { cumulativeSessionDiff } from "@/nocowboy/session-portability/cumulative-diff"

async function provide<R>(input: { directory: string; fn: () => R }): Promise<R> {
  const { provide } = await import("@/nocowboy/instance")
  return provide(input)
}

export namespace Sessions {
  export const Event = {
    RemoteStatusChanged: BusEvent.define(
      "nocowboy-sessions.remote-status-changed",
      Schema.Struct({
        enabled: Schema.Boolean,
        connected: Schema.Boolean,
      }),
    ),
  }

  export interface Interface {
    readonly init: () => Effect.Effect<void, unknown>
  }

  export class Service extends Context.Service<Service, Interface>()("@nocowboy/Sessions") {}

  const log = Log.create({ service: "nocowboy-sessions" })
  const runtime = makeRuntime(Auth.Service, Auth.defaultLayer)

  const Uuid = z.uuid()
  type Uuid = z.infer<typeof Uuid>

  const tokenValidKeyTemplate = "nocowboy-sessions:token-valid:"
  let tokenValidKey = tokenValidKeyTemplate + "unknown"

  const tokenKey = "nocowboy-sessions:token"
  const orgKey = "nocowboy-sessions:org"
  const clientKey = "nocowboy-sessions:client"
  const gitUrlKeyPrefix = "nocowboy-sessions:git-url:"

  const ttlMs = 10_000

  function clearCache() {
    clearInFlightCache(tokenKey)
    clearInFlightCache(tokenValidKey)
    clearInFlightCache(clientKey)
    clearInFlightCache(orgKey)
    clearInFlightCache(gitUrlKeyPrefix + Instance.worktree)
  }

  async function authValid(token: string, base: string) {
    const newTokenValidKey = tokenValidKeyTemplate + token

    if (newTokenValidKey !== tokenValidKey) {
      clearInFlightCache(tokenValidKey)

      tokenValidKey = newTokenValidKey
    }

    return withInFlightCache(tokenValidKey, 15 * 60_000, async () => {
      const response = await fetch(`${base}/api/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }).catch(() => undefined)

      // Don't cache transient network failures; allow future calls to retry.
      if (!response) return undefined

      const valid = response.ok
      return valid
    })
  }

  async function ncowboyToken() {
    return withInFlightCache(tokenKey, ttlMs, async () => {
      const auth = await runtime.runPromise((svc) => svc.get("kilo"))
      if (auth?.type === "api" && auth.key.length > 0) return auth.key
      if (auth?.type === "oauth" && auth.access.length > 0) return auth.access
      if (auth?.type === "wellknown" && auth.token.length > 0) return auth.token

      const key = process.env["NOCOWBOY_API_KEY"]?.trim()
      if (key) return key
      return undefined
    })
  }

  async function model(providerID: ProviderID, modelID: ModelID) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Provider.Service.use((svc) => svc.getModel(providerID, modelID)))
  }

  async function models(refs: Array<{ providerID: string; modelID: string }>) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(
      Provider.Service.use((svc) =>
        Effect.all(refs.map((ref) => svc.getModel(ProviderID.make(ref.providerID), ModelID.make(ref.modelID)))),
      ),
    )
  }

  type Client = {
    url: string
    fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  }

  function transport(info: Session.Info): SDK.Session {
    return {
      ...info,
      summary: info.summary
        ? {
            ...info.summary,
            diffs: info.summary.diffs?.filter(
              (diff): diff is typeof diff & { file: string } => diff.file !== undefined,
            ),
          }
        : undefined,
    }
  }

  function toSDKModel(m: Provider.Model): SDK.Model {
    return {
      id: m.id,
      providerID: m.providerID,
      api: m.api,
      name: m.name,
      capabilities: m.capabilities,
      cost: m.cost,
      limit: m.limit,
      status: m.status,
      options: m.options,
      headers: m.headers,
      release_date: m.release_date,
    }
  }

  function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message || error.name
    return String(error)
  }

  let configService: Config.Interface | undefined

  async function configGatewayUrl(): Promise<string | undefined> {
    // Prefer the instance-scoped Config service captured by Sessions.layer.
    // Running through the global AppRuntime here would re-load config (plugins
    // and remote config) on a hot ingest path and could stall session bootstrap.
    if (configService) {
      return Effect.runPromise(configService.get()).then(
        (config) => config.gateway_url,
        (error) => {
          log.warn("failed to read relay gateway config", { error: errorMessage(error) })
          return undefined
        },
      )
    }

    const { AppRuntime } = await import("@/effect/app-runtime")
    const config = await AppRuntime.runPromise(Config.Service.use((svc) => svc.get())).catch((error) => {
      log.warn("failed to read relay gateway config", { error: errorMessage(error) })
      return undefined
    })
    return config?.gateway_url
  }

  async function resolveGateway(): Promise<Gateway.Resolved> {
    return Gateway.resolve({ env: process.env, config: await configGatewayUrl() })
  }

  async function resolveGatewaySafe(): Promise<Gateway.Resolved | undefined> {
    return resolveGateway().catch((error) => {
      log.error("relay gateway configuration invalid", { error: errorMessage(error) })
      return undefined
    })
  }

  async function getClient(): Promise<Client | undefined> {
    return withInFlightCache(clientKey, ttlMs, async () => {
      const gateway = await resolveGatewaySafe()
      if (!gateway) return undefined
      const base = gateway.url

      const token = await ncowboyToken()
      if (!token) return undefined

      const valid = await authValid(token, base)
      if (!valid) return undefined

      const baseHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      }

      const withHeaders = (init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        for (const [k, v] of Object.entries(baseHeaders)) headers.set(k, v)
        return {
          ...init,
          headers,
        } satisfies RequestInit
      }

      return {
        url: base,
        fetch: (input, init) => fetch(input, withHeaders(init)),
      }
    })
  }

  const shareDisabled = process.env["NOCOWBOY_DISABLE_SHARE"] === "true" || process.env["NOCOWBOY_DISABLE_SHARE"] === "1"
  const ingestDisabled =
    process.env["NOCOWBOY_DISABLE_SESSION_INGEST"] === "true" || process.env["NOCOWBOY_DISABLE_SESSION_INGEST"] === "1"
  const debugIngest =
    process.env["NOCOWBOY_DEBUG_SESSION_INGEST"] === "true" || process.env["NOCOWBOY_DEBUG_SESSION_INGEST"] === "1"

  const ingest = IngestQueue.create({
    getShare: async (sessionId) => get(sessionId).catch(() => undefined),
    getClient,
    log: {
      ...(debugIngest ? { info: log.info.bind(log) } : {}),
      error: log.error.bind(log),
    },
    onAuthError: () => {
      // Non-retryable until credentials are fixed.
      // Clearing caches prevents repeated use of a now-invalid token/client.
      clearCache()
    },
  })

  // nocowboy_change start - once-per-process shutdown drain around the session ingest queue.
  // Overlapping shutdown paths (serve signals, worker RPC) must not double-flush, and a drain
  // failure must never block the rest of shutdown (upstream b2735bf).
  let ingestDrained: Promise<void> | undefined
  export function drainIngestForShutdown() {
    if (!ingestDrained) {
      ingestDrained = ingest.drain().catch((error) => {
        log.error("session ingest drain failed", { error })
      })
    }
    return ingestDrained
  }
  // nocowboy_change end

  const remoteEnabled = process.env["NOCOWBOY_REMOTE"] === "1"
  let remote: { conn: RemoteWS.Connection; sender: RemoteSender.Sender } | undefined
  let enabling: Promise<void> | undefined
  let remoteSeq = 0
  let gatewayInfo: Gateway.Resolved | undefined
  let lastRemoteError: string | undefined
  const focused = new Set<string>()
  let lastViewedDirectory: string | undefined
  const opened = new Set<string>()
  const statusSyncs = new Map<string, { running: boolean; dirty: boolean }>()
  const STATUS_TIMEOUT_MS = 3_000

  async function deriveStatus(sessionID: string): Promise<"idle" | "busy" | "question" | "permission" | "retry"> {
    const { AppRuntime } = await import("@/effect/app-runtime")
    const permissions = (await AppRuntime.runPromise(Permission.Service.use((svc) => svc.list()))).filter(
      (p) => p.sessionID === sessionID,
    )
    if (permissions.length > 0) return "permission"

    const questions = (await AppRuntime.runPromise(Question.Service.use((svc) => svc.list()))).filter(
      (q) => q.sessionID === sessionID,
    )
    if (questions.length > 0) return "question"

    const status = await AppRuntime.runPromise(SessionStatus.Service.use((svc) => svc.get(SessionID.make(sessionID))))
    if (status.type === "offline") return "retry"
    return status.type
  }

  async function deriveAndSyncStatus(sessionID: string) {
    const status = await withTimeout(deriveStatus(sessionID), STATUS_TIMEOUT_MS)
    await ingest.sync(sessionID, [{ type: "session_status", data: { status } }])
  }

  async function cumulative(sessionId: string, local: Snapshot.FileDiff[]) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(
      Storage.Service.use((storage) => cumulativeSessionDiff(storage, SessionID.make(sessionId), local)),
    )
  }

  export const layer = Layer.effect(
    Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      const config = yield* Config.Service
      configService = config
      const sessions = yield* Session.Service
      const state = yield* InstanceState.make(
        Effect.fn("Sessions.state")(function* () {
          if (ingestDisabled) return

          const watch = <D extends { type: string }>(
            def: D,
            fn: (evt: { properties: any }) => unknown | Promise<unknown>,
          ) =>
            bus.subscribe(def as never).pipe(
              Stream.runForEach((evt) =>
                EffectBridge.fromPromise(() => fn(evt as { properties: any })).pipe(
                  Effect.catchCause((cause) =>
                    Effect.sync(() => log.error("subscriber failed", { type: def.type, cause })),
                  ),
                ),
              ),
              Effect.forkScoped,
            )

          yield* watch(Session.Event.Created, (evt) => {
            const sessionID = evt.properties.info.id
            return create(sessionID).catch((error) => log.error("share init create failed", { sessionID, error }))
          })
          yield* watch(Session.Event.Updated, async (evt) => {
            const sessionID = evt.properties.sessionID
            const session = await Effect.runPromise(sessions.get(sessionID).pipe(Effect.orElseSucceed(() => null)))
            if (!session) return
            await ingest.sync(sessionID, [
              { type: "nocowboy_meta", data: await meta(sessionID) },
              { type: "session", data: transport(session) },
            ])
          })
          yield* watch(MessageV2.Event.Updated, async (evt) => {
            await ingest.sync(evt.properties.info.sessionID, [{ type: "message", data: evt.properties.info }])
            if (evt.properties.info.role !== "user") return
            const mdl = await model(evt.properties.info.model.providerID, evt.properties.info.model.modelID)
            await ingest.sync(evt.properties.info.sessionID, [{ type: "model", data: [toSDKModel(mdl)] }])
          })
          yield* watch(MessageV2.Event.PartUpdated, (evt) =>
            ingest.sync(evt.properties.part.sessionID, [{ type: "part", data: evt.properties.part }]),
          )
          yield* watch(Session.Event.Diff, (evt) =>
            cumulative(evt.properties.sessionID, evt.properties.diff).then((diff) =>
              ingest.sync(evt.properties.sessionID, [{ type: "session_diff", data: diff }]),
            ),
          )
          yield* watch(Session.Event.TurnOpen, (evt) =>
            ingest.sync(evt.properties.sessionID, [{ type: "session_open", data: {} }]),
          )
          // nocowboy_change start - flush the terminal batch as soon as a session closes instead of
          // waiting for the ~1s debounce window (upstream b2735bf)
          yield* watch(Session.Event.TurnClose, async (evt) => {
            const sessionID = evt.properties.sessionID
            await ingest.sync(sessionID, [{ type: "session_close", data: { reason: evt.properties.reason } }])
            await ingest.flush(sessionID)
          })
          // nocowboy_change end

          const sync = (evt: { properties: { sessionID: string } }) => {
            const sessionID = evt.properties.sessionID
            const current = statusSyncs.get(sessionID)
            if (current?.running) {
              current.dirty = true
              return
            }

            const entry = current ?? { running: false, dirty: false }
            statusSyncs.set(sessionID, entry)

            const fail = (error: unknown) => {
              const dirty = entry.dirty
              statusSyncs.delete(sessionID)
              log.error("status sync failed", { sessionID, error: String(error) })
              if (dirty) sync(evt)
            }

            const loop = async () => {
              entry.running = true
              entry.dirty = false
              await deriveAndSyncStatus(sessionID)
              if (entry.dirty) {
                void loop().catch(fail)
                return
              }
              statusSyncs.delete(sessionID)
            }

            void loop().catch(fail)
          }
          yield* watch(SessionStatus.Event.Status, sync)
          yield* watch(Question.Event.Asked, sync)
          yield* watch(Question.Event.Replied, sync)
          yield* watch(Question.Event.Rejected, sync)
          yield* watch(Permission.Event.Asked, sync)
          yield* watch(Permission.Event.Replied, sync)

          const cfg = yield* config.getGlobal()
          if (remoteEnabled || cfg.remote_control) {
            yield* Effect.sync(
              () => void enableRemote().catch((err) => log.warn("remote not enabled", { error: String(err) })),
            )
          }
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              statusSyncs.clear()
              disableRemote()
            }),
          )
        }),
      )

      const init = Effect.fn("Sessions.init")(function* () {
        yield* InstanceState.get(state)
      })

      return Service.of({ init })
    }),
  )

  export const defaultLayer = layer.pipe(
    Layer.provide(Bus.layer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Session.defaultLayer),
  )

  export async function enableRemote() {
    if (remote) return
    if (ingestDisabled) return
    if (enabling) return enabling
    const seq = ++remoteSeq

    enabling = (async () => {
      // Resolve the gateway before touching the network. An empty or malformed
      // setting must surface as an actionable configuration error, never as a
      // WebSocket pointed at "" (which dies silently).
      const gateway = await resolveGateway()
      gatewayInfo = gateway
      lastRemoteError = undefined

      const token = await ncowboyToken()
      if (!token) {
        throw new Error("Unable to enable remote: no NoCowboy credentials found. Run `nocowboy auth login`.")
      }

      const valid = await authValid(token, gateway.url)
      if (valid === false) {
        throw new Error("Unable to enable remote: invalid or expired NoCowboy credentials. Run `nocowboy auth login`.")
      }
      if (valid === undefined)
        throw new Error(
          `Unable to enable remote: failed to verify NoCowboy credentials against ${gateway.url}. ` +
            "Check network access to the relay gateway or run `nocowboy auth login`.",
        )

      if (seq !== remoteSeq) return
      void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: true, connected: false })

      const url = Gateway.toWebSocket(gateway.url)

      // Capture directory so the heartbeat timer can re-enter the Instance context
      // (setInterval runs outside AsyncLocalStorage scope)
      const directory = Instance.directory
      const getSessions = async () => {
        const [gitUrl, gitBranch] = await Promise.all([
          getGitUrl().catch(() => undefined),
          branch().catch(() => undefined),
        ])
        const { AppRuntime } = await import("@/effect/app-runtime")
        const statusMap = await AppRuntime.runPromise(SessionStatus.Service.use((svc) => svc.list()))
        const statuses: Record<string, SessionStatus.Info> = Object.fromEntries(statusMap)
        const ids = new Set(Object.keys(statuses))
        for (const id of focused) ids.add(id)
        for (const id of opened) ids.add(id)
        const results = await AppRuntime.runPromise(
          Session.Service.use((svc) =>
            Effect.all(
              [...ids].map((id) =>
                svc.get(SessionID.make(id)).pipe(
                  Effect.map((session) => ({
                    id,
                    status: statuses[id]?.type ?? ("idle" as const),
                    title: session.title,
                    parentSessionId: session.parentID,
                    gitUrl,
                    gitBranch,
                  })),
                  Effect.orElseSucceed(() => undefined),
                ),
              ),
            ),
          ),
        )
        const sessions = results.filter((r): r is NonNullable<typeof r> => !!r)
        return {
          sessions,
          focused: focused.size > 0 ? [...focused] : undefined,
          open: opened.size > 0 ? [...opened] : undefined,
        }
      }

      const conn = RemoteWS.connect({
        url,
        getToken: ncowboyToken,
        withContext: (fn) => provide({ directory, fn }),
        getSessions,
        log,
        onOpen: () => {
          lastRemoteError = undefined
          void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: true, connected: true })
        },
        onDisconnect: () => {
          void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: !!remote, connected: false })
        },
        onError: (message) => {
          lastRemoteError = message
          log.warn("remote relay error", { error: message })
        },
        onMessage: (msg) => {
          // Must run inside Instance.provide so Bus.subscribeAll can access
          // the instance-scoped subscription map via Instance.state().
          void provide({ directory, fn: () => sender.handle(msg) })
        },
        onClose: () => disableRemote(),
      })

      const sender = RemoteSender.create({
        conn,
        directory: Instance.directory,
        log,
      })

      if (seq !== remoteSeq) {
        sender.dispose()
        conn.close()
        return
      }

      remote = { conn, sender }
      log.info("remote connection enabled", { connected: conn.connected, gateway: gateway.url, source: gateway.source })
      Telemetry.trackRemoteConnectionOpened()
      void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: true, connected: conn.connected })
    })()
      .catch((err) => {
        lastRemoteError = errorMessage(err)
        if (remoteSeq === seq && !remote)
          void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: false, connected: false })
        throw err
      })
      .finally(() => {
        if (remoteSeq === seq) enabling = undefined
      })

    return enabling
  }

  export function disableRemote() {
    remoteSeq += 1
    const pending = !!enabling
    enabling = undefined
    if (!remote) {
      if (pending) void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: false, connected: false })
      return
    }
    remote.sender.dispose()
    remote.conn.close()
    remote = undefined
    log.info("remote connection disabled")
    void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: false, connected: false })
  }

  export function remoteStatus(): Gateway.StatusView {
    return {
      enabled: !!remote || !!enabling,
      connected: remote?.conn.connected ?? false,
      url: gatewayInfo?.url,
      source: gatewayInfo?.source,
      lastError: lastRemoteError,
    }
  }

  /**
   * Full status report for `nocowboy remote --status` and the HTTP status
   * endpoint: resolves the configured gateway even before a connection has
   * been attempted.
   */
  export async function remoteStatusReport(): Promise<Gateway.StatusView> {
    const current = remoteStatus()
    try {
      const gateway = await resolveGateway()
      return { ...current, url: gateway.url, source: gateway.source }
    } catch (error) {
      return { ...current, lastError: current.lastError ?? errorMessage(error) }
    }
  }
  /**
   * Session ids the TUI currently has focused or open.
   *
   * Exposed for the memory guard: under pressure it compacts the sessions that
   * are actually holding a prompt context, and those are exactly the viewed
   * ones. Returns a copy so a caller cannot mutate the live set.
   */
  export function viewedSessions(): string[] {
    return [...new Set([...focused, ...opened])]
  }

  /**
   * Directory of the instance that last reported its viewed sessions. The
   * registry is process-wide but instances are not enumerable, so pressure
   * relief re-enters the last known instance — the one the TUI is looking at.
   */
  export function viewedDirectory(): string | undefined {
    return lastViewedDirectory
  }

  export function setViewedSessions(input: {
    focused: readonly string[]
    open?: readonly string[]
    directory?: string
  }) {
    focused.clear()
    opened.clear()
    for (const id of input.focused) {
      focused.add(id)
    }
    for (const id of input.open ?? []) {
      opened.add(id)
    }
    if (input.directory) lastViewedDirectory = input.directory
    if (remote) void remote.conn.heartbeat().catch((err) => log.warn("heartbeat failed", { error: String(err) }))
  }

  export async function create(sessionId: string) {
    const result = await bootstrap(sessionId)
    if (!result) return { id: "", ingestPath: "" }

    void fullSync(sessionId).catch((error) => log.error("share full sync failed", { sessionId, error }))

    return result
  }

  export async function bootstrap(sessionId: string) {
    if (ingestDisabled) {
      log.info("session bootstrap skipped: ingest disabled", { sessionId })
      return
    }

    const client = await getClient()
    if (!client) {
      log.info("session bootstrap skipped: no client", { sessionId })
      return
    }

    log.info("creating session", { sessionId })

    const response = await client.fetch(`${client.url}/api/session`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    })

    if (!response.ok) {
      throw new Error(`Unable to create session ${sessionId}: ${response.status} ${response.statusText}`)
    }

    const result = (await response.json()) as { id: string; ingestPath: string }

    await save(sessionId, result)

    log.info("session bootstrap completed", { sessionId })

    return result
  }

  export async function share(sessionId: string) {
    if (ingestDisabled) {
      throw new Error("Session ingest is disabled (KILO_DISABLE_SESSION_INGEST=1)")
    }

    if (shareDisabled) {
      throw new Error("Sharing is disabled (KILO_DISABLE_SHARE=1)")
    }

    const client = await getClient()
    if (!client) {
      throw new Error("Unable to share session: no NoCowboy credentials found. Run `nocowboy auth login`.")
    }

    const current = (await get(sessionId).catch(() => undefined)) ?? (await create(sessionId))
    if (!current.id || !current.ingestPath) {
      throw new Error(`Unable to share session ${sessionId}: failed to initialize session sync.`)
    }

    log.info("sharing", { sessionId })

    const response = await client.fetch(`${client.url}/api/session/${encodeURIComponent(sessionId)}/share`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    })

    if (!response.ok) {
      throw new Error(`Unable to share session ${sessionId}: ${response.status} ${response.statusText}`)
    }

    const result = (await response.json()) as { public_id?: string }
    if (!result.public_id) {
      throw new Error(`Unable to share session ${sessionId}: server did not return a public id`)
    }

    const url = ``

    await save(sessionId, {
      ...current,
      url,
    })

    return { url }
  }

  export async function unshare(sessionId: string) {
    if (ingestDisabled) {
      throw new Error("Session ingest is disabled (KILO_DISABLE_SESSION_INGEST=1)")
    }

    if (shareDisabled) {
      throw new Error("Unshare is disabled (KILO_DISABLE_SHARE=1)")
    }

    const client = await getClient()
    if (!client) {
      throw new Error("Unable to unshare session: no NoCowboy credentials found. Run `nocowboy auth login`.")
    }

    log.info("unsharing", { sessionId })

    const response = await client.fetch(`${client.url}/api/session/${encodeURIComponent(sessionId)}/unshare`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    })

    if (!response.ok) {
      throw new Error(`Unable to unshare session ${sessionId}: ${response.status} ${response.statusText}`)
    }

    const current = await get(sessionId).catch(() => undefined)
    if (!current) return

    const next = {
      ...current,
    }
    delete next.url

    await save(sessionId, next)
  }

  type Share = {
    id: string
    url?: string
    ingestPath: string
  }

  async function save(sessionId: string, share: Share) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Storage.Service.use((svc) => svc.write(["session_share", sessionId], share)))
  }

  async function get(sessionId: string) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Storage.Service.use((svc) => svc.read<Share>(["session_share", sessionId])))
  }

  export async function remove(sessionId: string) {
    const client = await getClient()
    if (!client) return

    log.info("removing share", { sessionId })

    const share = await get(sessionId)
    if (!share) return

    const response = await client
      .fetch(`${client.url}/api/session/${encodeURIComponent(share.id)}`, {
        method: "DELETE",
      })
      .catch(() => undefined)

    if (!response) {
      log.error("share remove failed", { sessionId, error: "network" })
      return
    }

    if (!response.ok) {
      log.error("share remove failed", {
        sessionId,
        status: response.status,
        statusText: response.statusText,
      })
      return
    }

    const { AppRuntime } = await import("@/effect/app-runtime")
    await AppRuntime.runPromise(Storage.Service.use((svc) => svc.remove(["session_share", sessionId])))
  }

  async function fullSync(sessionId: string) {
    log.info("full sync", { sessionId })

    const { AppRuntime } = await import("@/effect/app-runtime")
    const [session, local] = await AppRuntime.runPromise(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const summary = yield* SessionSummary.Service
        return yield* Effect.all([
          sessions.get(SessionID.make(sessionId)),
          summary.diff({ sessionID: SessionID.make(sessionId) }),
        ])
      }),
    )
    const diffs = await cumulative(sessionId, local)
    const messages = await Array.fromAsync(MessageV2.stream(SessionID.make(sessionId)))
    messages.reverse()
    const mdls = await models(
      messages.filter((m) => m.info.role === "user").map((m) => (m.info as SDK.UserMessage).model),
    )

    const data: IngestQueue.Data[] = [
      {
        type: "nocowboy_meta",
        data: await meta(sessionId),
      },
      {
        type: "session",
        data: transport(session),
      },
      ...messages.map((x) => ({
        type: "message" as const,
        data: x.info as SDK.Message,
      })),
      ...messages.flatMap((x) => x.parts.map((y) => ({ type: "part" as const, data: y as SDK.Part }))),
      {
        type: "session_diff",
        data: diffs,
      },
      {
        type: "model",
        data: mdls.map(toSDKModel),
      },
      {
        type: "session_status",
        data: { status: await deriveStatus(sessionId) },
      },
    ]
    await ingest.sync(sessionId, data)
  }

  /** Normalize a git remote URL: strip credentials, query params, and hash. Returns undefined for unrecognized formats. */
  function normalizeGitUrl(raw: string): string | undefined {
    const ssh = raw.match(/^git@([^:]+):(.+)$/)
    if (ssh) return `git@${ssh[1]}:${ssh[2].split("?")[0]}`
    try {
      const parsed = new URL(raw)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
      parsed.username = ""
      parsed.password = ""
      parsed.search = ""
      parsed.hash = ""
      return parsed.toString()
    } catch {
      return undefined
    }
  }

  async function getGitUrl(): Promise<string | undefined> {
    return withInFlightCache(gitUrlKeyPrefix + Instance.worktree, ttlMs, async () => {
      const repo = simpleGit(Instance.worktree)
      const remotes = await repo.getRemotes(true).catch(() => [])
      if (remotes.length === 0) return undefined

      const names = remotes.map((r) => r.name)
      const remote = names.includes("origin")
        ? "origin"
        : remotes.length === 1
          ? names[0]
          : names.includes("upstream")
            ? "upstream"
            : undefined

      if (!remote) return undefined

      const url = remotes.find((r) => r.name === remote)?.refs.fetch ?? ""
      return url ? normalizeGitUrl(url) : undefined
    })
  }

  async function branch() {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Vcs.Service.use((svc) => svc.branch()))
  }

  async function meta(sessionId?: string) {
    const override = sessionId ? NoCowboySession.resolvePlatform(sessionId) : undefined
    const platform = override || process.env["NOCOWBOY_PLATFORM"] || "cli"
    const orgId = await getOrgId()
    const gitBranch = await branch().catch(() => undefined)
    const gitUrl = await getGitUrl().catch(() => undefined)

    return {
      platform,
      ...(orgId ? { orgId } : {}),
      ...(gitUrl ? { gitUrl } : {}),
      ...(gitBranch ? { gitBranch } : {}),
    }
  }

  async function getOrgId(): Promise<Uuid | undefined> {
    const env = process.env["NOCOWBOY_ORG_ID"]
    if (isUuid(env)) return env

    return withInFlightCache(orgKey, ttlMs, async () => {
      const auth = await runtime.runPromise((svc) => svc.get("kilo"))
      if (auth?.type === "oauth" && isUuid(auth.accountId)) return auth.accountId
      return undefined
    })
  }

  function isUuid(value: string | undefined): value is Uuid {
    if (!value) return false
    return Uuid.safeParse(value).success
  }
}
