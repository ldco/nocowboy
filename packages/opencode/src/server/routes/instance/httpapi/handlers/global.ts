import { Config } from "@/config/config"
import { GlobalBus, type GlobalEvent as GlobalBusEvent } from "@/bus/global"
import { GoalService } from "@/nocowboy/session/goal" // nocowboy_change
import { Autopilot } from "@/nocowboy/session/autopilot" // nocowboy_change - run stage
import { EffectBridge } from "@/effect/bridge"
import { Bus } from "@/bus"
import { Installation } from "@/installation"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build handshake
import { Database, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import * as Log from "@nocowboy/core/util/log"
import { Effect, Queue, Schema } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { RootHttpApi } from "../api"
import { GlobalUpgradeInput } from "../groups/global"
import { ClientPresence } from "@/server/client-presence"
import { ClientId } from "@/server/client-id"
import { OrphanStop } from "@/nocowboy/session/orphan-stop"

const log = Log.create({ service: "server" })

function eventData(data: unknown): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: undefined,
    data: JSON.stringify(data),
  }
}

/**
 * The project directory a session belongs to, so a restored roadmap run can
 * report its current stage from docs/roadmap.json. Best-effort: a row that
 * cannot be read just omits the step.
 */
function sessionDirectory(sessionID: string): string | undefined {
  try {
    return Database.use((db) =>
      db
        .select({ directory: SessionTable.directory })
        .from(SessionTable)
        .where(eq(SessionTable.id, SessionID.make(sessionID)))
        .get(),
    )?.directory
  } catch {
    return undefined
  }
}

// nocowboy_change: seed live goal state when a client connects, so the TUI
// autopilot badge is correct immediately — including a goal restored after a
// restart — instead of waiting for the next goal mutation. `directory: "global"`
// makes the client accept the event regardless of the active project; the
// payload is keyed by sessionID, so only the matching session reacts.
//
// The seed carries the current roadmap stage and progress too, so the indicator
// names the step the run is on the moment the client connects — not only after
// the next goal bump. Best-effort: an unreadable roadmap omits the fields.
async function initialGoalEvents(): Promise<GlobalBusEvent[]> {
  const events: GlobalBusEvent[] = []
  for (const { sessionID, goal } of GoalService.list()) {
    const directory = sessionDirectory(sessionID)
    const stage = directory ? await Autopilot.goalStage(directory, goal) : undefined
    events.push({
      directory: "global",
      payload: {
        id: Bus.createID(),
        type: "session.goal",
        properties: {
          sessionID,
          goal: {
            condition: goal.condition,
            react: goal.react,
            maxTurns: goal.maxTurns,
            auto: goal.auto,
            roadmap: goal.roadmap,
            ...(stage ?? {}),
          },
        },
      },
    })
  }
  return events
}

/** Flatten the (async) goal seed into the event stream, preserving order. */
function goalSeedStream() {
  return Stream.fromEffect(Effect.promise(() => initialGoalEvents())).pipe(
    Stream.flatMap((events) => Stream.fromIterable(events)),
  )
}

function parseBody(body: string) {
  try {
    return JSON.parse(body || "{}") as unknown
  } catch {
    return undefined
  }
}

function eventResponse(project: string | undefined, client: string | undefined) {
  const events = Stream.callback<GlobalBusEvent>((queue) => {
    const handler = (event: GlobalBusEvent) => Queue.offerUnsafe(queue, event)
    return Effect.acquireRelease(
      Effect.sync(() => GlobalBus.on("event", handler)),
      () => Effect.sync(() => GlobalBus.off("event", handler)),
    )
  })
  const heartbeat = Stream.tick("10 seconds").pipe(
    Stream.drop(1),
    Stream.map(() => ({ payload: { id: Bus.createID(), type: "server.heartbeat", properties: {} } })),
  )

  return HttpServerResponse.stream(
    // Presence is counted per subscription, not per handler: the stream is
    // consumed once and `ensuring` runs on every termination, including a
    // client whose terminal was killed (the socket closes, the stream ends).
    Stream.suspend(() => {
      const release = ClientPresence.attach(project, client)
      log.info("global event connected", { project, client, clients: ClientPresence.count() })
      return Stream.make({ payload: { id: Bus.createID(), type: "server.connected", properties: {} } }).pipe(
        Stream.concat(goalSeedStream()),
        Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
        Stream.map(eventData),
        Stream.pipeThroughChannel(Sse.encode()),
        Stream.encodeText,
        Stream.ensuring(Effect.sync(release)),
        Stream.ensuring(Effect.sync(() => log.info("global event disconnected"))),
      )
    }),
    {
      contentType: "text/event-stream",
      headers: {
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      },
    },
  )
}

export const globalHandlers = HttpApiBuilder.group(RootHttpApi, "global", (handlers) =>
  Effect.gen(function* () {
    // A daemon outlives the TUI that attached to it. When the last event
    // stream closes, pause armed goals and interrupt in-flight runs instead of
    // continuing a roadmap with nobody watching.
    OrphanStop.watch()
    const config = yield* Config.Service
    const installation = yield* Installation.Service
    const bridge = yield* EffectBridge.make()

    const health = Effect.fn("GlobalHttpApi.health")(function* () {
      return BuildIdentity.health()
    })

    const event = Effect.fn("GlobalHttpApi.event")(function* (ctx: {
      request: HttpServerRequest.HttpServerRequest
    }) {
      const headers = ctx.request.headers as Record<string, string | undefined>
      return eventResponse(ClientId.projectOf(ctx.request), ClientId.fromHeaders(headers))
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      return yield* config.getGlobal()
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      const result = yield* config.updateGlobal(ctx.payload)
      if (result.changed) {
        yield* bridge.run(
          disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true }).pipe(Effect.catchCause(() => Effect.void)),
        )
      }
      return result.info
    })

    const dispose = Effect.fn("GlobalHttpApi.dispose")(function* () {
      yield* disposeAllInstancesAndEmitGlobalDisposed()
      return true
    })

    const upgrade = Effect.fn("GlobalHttpApi.upgrade")(function* (ctx: { payload: typeof GlobalUpgradeInput.Type }) {
      const method = yield* installation.method()
      if (method === "unknown") {
        return {
          status: 400,
          body: { success: false as const, error: "Unknown installation method" },
        }
      }
      const target = ctx.payload.target || (yield* installation.latest(method))
      const result = yield* installation.upgrade(method, target).pipe(
        Effect.as({ status: 200, body: { success: true as const, version: target } }),
        Effect.catch((err) =>
          Effect.succeed({
            status: 500,
            body: {
              success: false as const,
              error: err instanceof Error ? err.message : String(err),
            },
          }),
        ),
      )
      if (!result.body.success) return result
      GlobalBus.emit("event", {
        directory: "global",
        payload: {
          type: Installation.Event.Updated.type,
          properties: { version: target },
        },
      })
      return result
    })

    const upgradeRaw = Effect.fn("GlobalHttpApi.upgradeRaw")(function* (ctx: {
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      const json = parseBody(body)
      if (json === undefined) {
        return HttpServerResponse.jsonUnsafe({ success: false, error: "Invalid request body" }, { status: 400 })
      }
      const payload = yield* Schema.decodeUnknownEffect(GlobalUpgradeInput)(json).pipe(
        Effect.map((payload) => ({ valid: true as const, payload })),
        Effect.catch(() => Effect.succeed({ valid: false as const })),
      )
      if (!payload.valid) {
        return HttpServerResponse.jsonUnsafe({ success: false, error: "Invalid request body" }, { status: 400 })
      }
      const result = yield* upgrade({ payload: payload.payload })
      return HttpServerResponse.jsonUnsafe(result.body, { status: result.status })
    })

    return handlers
      .handle("health", health)
      .handleRaw("event", event)
      .handle("configGet", configGet)
      .handle("configUpdate", configUpdate)
      .handle("dispose", dispose)
      .handleRaw("upgrade", upgradeRaw)
  }),
)
