import { Bus } from "@/bus"
import * as Log from "@nocowboy/core/util/log"
import { Effect } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { EventReplay } from "../event-replay"
import { ClientPresence } from "@/server/client-presence"
import { ClientId } from "@/server/client-id"
import { EventApi } from "../groups/event"

const log = Log.create({ service: "server" })

function eventData(frame: EventReplay.Frame): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: frame.id,
    data: JSON.stringify(frame.data),
  }
}

function frameType(frame: EventReplay.Frame): string | undefined {
  const data = frame.data as { type?: unknown } | null
  return typeof data?.type === "string" ? data.type : undefined
}

function lastEventID(request: HttpServerRequest.HttpServerRequest): string | undefined {
  const headers = request.headers as Record<string, string | undefined>
  const value = headers["last-event-id"] ?? headers["Last-Event-ID"]
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function eventResponse(
  replay: EventReplay.Interface,
  resumeFrom: string | undefined,
  project: string | undefined,
  client: string | undefined,
) {
  return Effect.gen(function* () {
    // `connect` must run in the request context: the replay stream resolves
    // instance services when it is created, not when it is consumed.
    const frames = yield* replay.connect(resumeFrom)
    return HttpServerResponse.stream(
      Stream.suspend(() => {
        // Count this UI subscription exactly like the global stream: an
        // instance-scoped client is still a human watching the run.
        const release = ClientPresence.attach(project, client)
        log.info("event connected", { project, client, clients: ClientPresence.count() })
        return frames.pipe(
          Stream.takeUntil((frame) => frameType(frame) === "server.instance.disposed"),
          Stream.map(eventData),
          Stream.pipeThroughChannel(Sse.encode()),
          Stream.encodeText,
          Stream.ensuring(Effect.sync(release)),
          Stream.ensuring(Effect.sync(() => log.info("event disconnected"))),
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
  })
}

export const eventHandlers = HttpApiBuilder.group(EventApi, "event", (handlers) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const replay = EventReplay.make(bus)
    return handlers.handleRaw(
      "subscribe",
      Effect.fn("EventHttpApi.subscribe")(function* (ctx: { request: HttpServerRequest.HttpServerRequest }) {
        const headers = ctx.request.headers as Record<string, string | undefined>
        return yield* eventResponse(
          replay,
          lastEventID(ctx.request),
          ClientId.projectOf(ctx.request),
          ClientId.fromHeaders(headers),
        )
      }),
    )
  }),
)
