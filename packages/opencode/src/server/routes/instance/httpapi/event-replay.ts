import { Bus } from "@/bus"
import { InstanceRef } from "@/effect/instance-ref"
import type { InstanceContext } from "@/project/instance-context"
import { InstanceState } from "@/effect/instance-state"
import { registerDisposer } from "@/effect/instance-registry"
import * as Log from "@nocowboy/core/util/log"
import { Cause, Duration, Effect, Fiber, Queue, Stream } from "effect"

const log = Log.create({ service: "event-replay" })

/** Default number of replayable events kept per instance. */
export const DEFAULT_CAPACITY = 1024

/** Environment variable that overrides the replay buffer capacity. */
export const CAPACITY_ENV = "NOCOWBOY_EVENT_REPLAY_CAPACITY"

/** Event envelope sent to SSE clients. `data` is the unchanged legacy payload. */
export type Frame = {
  readonly id: string
  readonly data: unknown
}

const ID_SEPARATOR = "-"

function sequenceOf(id: string): number {
  return Number(id.slice(id.lastIndexOf(ID_SEPARATOR) + 1))
}

export type ResyncReason = "overflow" | "unknown"

export type ResumeOutcome =
  | {
      readonly type: "replay"
      readonly frames: ReadonlyArray<Frame>
      readonly highWaterMark: number
    }
  | {
      readonly type: "resync"
      readonly reason: ResyncReason
      readonly highWaterMark: number
    }

export interface EventLog {
  /** Token identifying this buffer generation; stale ids from another generation are rejected. */
  readonly generation: string
  /**
   * Allocate a monotonic id without storing the payload. Used for frames that
   * must stay out of the replay buffer (connected, heartbeat, resync).
   */
  readonly allocate: (data: unknown) => Frame
  /** Allocate a monotonic id and store the payload in the bounded buffer. */
  readonly append: (data: unknown) => Frame
  /** Resolve a `Last-Event-ID` into a replay list or an explicit resync. */
  readonly resume: (lastEventID: string | undefined) => ResumeOutcome
  /** Highest id handed out so far, stored or not. */
  readonly highWaterMark: () => number
  /** Number of currently buffered events. */
  readonly size: () => number
  /** Highest id evicted from the buffer (0 until the first eviction). */
  readonly evictedThrough: () => number
}

type Entry = {
  readonly id: number
  readonly data: unknown
}

/**
 * Bounded ring buffer of monotonic, replayable events.
 *
 * Ids are allocated for every frame, but only `append` stores a payload. That
 * keeps heartbeats on the wire without letting them displace replayable
 * events. A `Last-Event-ID` older than the oldest retained event yields an
 * explicit resync instead of silently returning a gap.
 */
export function createEventLog(capacity: number, generation: string = Bus.createID()): EventLog {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) {
    throw new RangeError(`event replay capacity must be a positive safe integer, got ${capacity}`)
  }

  const entries = new Array<Entry | undefined>(capacity)
  let start = 0
  let count = 0
  let highWaterMark = 0
  let evictedThrough = 0

  const frame = (id: number, data: unknown): Frame => ({ id: `${generation}${ID_SEPARATOR}${id}`, data })

  const parseID = (id: string): { generation: string; sequence: number } | undefined => {
    const index = id.lastIndexOf(ID_SEPARATOR)
    if (index <= 0) return undefined
    const sequence = id.slice(index + 1)
    if (!/^(0|[1-9][0-9]*)$/.test(sequence)) return undefined
    const parsed = Number(sequence)
    if (!Number.isSafeInteger(parsed)) return undefined
    return { generation: id.slice(0, index), sequence: parsed }
  }

  const replayAfter = (after: number): Array<Frame> => {
    const result: Array<Frame> = []
    for (let index = 0; index < count; index += 1) {
      const entry = entries[(start + index) % capacity]
      if (!entry) throw new Error("event replay buffer invariant violated")
      if (entry.id > after) result.push(frame(entry.id, entry.data))
    }
    return result
  }

  return {
    generation,
    allocate(data) {
      highWaterMark += 1
      return frame(highWaterMark, data)
    },
    append(data) {
      highWaterMark += 1
      const entry: Entry = { id: highWaterMark, data }
      const slot = count < capacity ? (start + count) % capacity : start
      if (count < capacity) {
        entries[slot] = entry
        count += 1
      } else {
        const evicted = entries[start]
        if (!evicted) throw new Error("event replay buffer invariant violated")
        evictedThrough = evicted.id
        entries[start] = entry
        start = (start + 1) % capacity
      }
      return frame(entry.id, data)
    },
    resume(lastEventID) {
      const high = highWaterMark
      if (lastEventID === undefined) return { type: "replay", frames: [], highWaterMark: high }

      const parsed = parseID(lastEventID)
      if (!parsed || parsed.generation !== generation) {
        return { type: "resync", reason: "unknown", highWaterMark: high }
      }
      if (parsed.sequence > high) return { type: "resync", reason: "unknown", highWaterMark: high }
      if (parsed.sequence < evictedThrough) return { type: "resync", reason: "overflow", highWaterMark: high }

      return { type: "replay", frames: replayAfter(parsed.sequence), highWaterMark: high }
    },
    highWaterMark: () => highWaterMark,
    size: () => count,
    evictedThrough: () => evictedThrough,
  }
}

/** Read the configured capacity, falling back to the default on invalid input. */
export function capacityFromEnv(env: Record<string, string | undefined> = process.env): number {
  const raw = env[CAPACITY_ENV]
  if (raw === undefined || raw === "") return DEFAULT_CAPACITY
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) {
    log.warn("invalid event replay capacity, using default", { value: raw, fallback: DEFAULT_CAPACITY })
    return DEFAULT_CAPACITY
  }
  return value
}

type Envelope = {
  readonly id: string
  readonly type: string
  readonly properties: Record<string, unknown>
}

const envelope = (type: string, properties: Record<string, unknown>): Envelope => ({
  id: Bus.createID(),
  type,
  properties,
})

export const DEFAULT_HEARTBEAT_INTERVAL = "10 seconds"

/**
 * Heartbeat producer used by the live SSE path. Exported so tests can drive it
 * with a short interval and assert that heartbeats consume ids without
 * entering the replay buffer.
 */
export function heartbeatStream(
  events: EventLog,
  interval: Duration.Input = DEFAULT_HEARTBEAT_INTERVAL,
): Stream.Stream<Frame> {
  return Stream.tick(interval).pipe(
    Stream.drop(1),
    Stream.map(() => events.allocate(envelope("server.heartbeat", {}))),
  )
}

type Subscriber = Queue.Queue<Frame, Cause.Done>

type State = {
  readonly events: EventLog
  readonly subscribers: Set<Subscriber>
  readonly fiber: Fiber.Fiber<void, never>
}

type Hub = {
  readonly bus: Bus.Interface
  readonly registry: Map<string, State>
  readonly creators: Map<string, Effect.Effect<Effect.Effect<State>>>
  readonly disposed: Map<string, number>
}

// One hub per server layer build. A module-level disposer keeps the registry
// independent of the request/ScopedCache lifecycle, so an instance disposal can
// only end that instance's streams instead of interrupting an in-flight cache
// lookup (which surfaced as a 503 under the full test suite).
const hubs = new Set<Hub>()

function disposeState(hub: Hub, directory: string): Effect.Effect<void> {
  hub.disposed.set(directory, (hub.disposed.get(directory) ?? 0) + 1)
  hub.creators.delete(directory)
  const state = hub.registry.get(directory)
  if (!state) return Effect.void
  hub.registry.delete(directory)
  return Effect.gen(function* () {
    yield* Fiber.interrupt(state.fiber)
    for (const queue of state.subscribers) Queue.endUnsafe(queue)
    state.subscribers.clear()
  })
}

registerDisposer(async (directory) => {
  await Promise.allSettled([...hubs].map((hub) => Effect.runPromise(disposeState(hub, directory))))
})

function createState(hub: Hub, ctx: InstanceContext): Effect.Effect<State> {
  return Effect.gen(function* () {
    const epoch = hub.disposed.get(ctx.directory) ?? 0
    const events = createEventLog(capacityFromEnv())
    const subscribers = new Set<Subscriber>()

    // `forkDetach` ties the producer to the instance registry, not to the
    // request fiber, so request completion or interruption cannot kill history.
    const fiber = yield* hub.bus.subscribeAll().pipe(
      Stream.map((event) => events.append(event)),
      Stream.merge(heartbeatStream(events), { haltStrategy: "left" }),
      Stream.runForEach((frame) =>
        Effect.sync(() => {
          for (const queue of subscribers) Queue.offerUnsafe(queue, frame)
        }),
      ),
      Effect.provideService(InstanceRef, ctx),
      Effect.forkDetach({ startImmediately: true }),
    )

    const state: State = { events, subscribers, fiber }
    // The instance may have been disposed while the producer was starting.
    if ((hub.disposed.get(ctx.directory) ?? 0) !== epoch) {
      yield* Fiber.interrupt(fiber)
      return state
    }
    hub.registry.set(ctx.directory, state)
    return state
  })
}

function acquire(hub: Hub, ctx: InstanceContext): Effect.Effect<State> {
  return Effect.suspend(() => {
    const existing = hub.registry.get(ctx.directory)
    if (existing) return Effect.succeed(existing)

    let creator = hub.creators.get(ctx.directory)
    if (!creator) {
      creator = Effect.cached(createState(hub, ctx))
      hub.creators.set(ctx.directory, creator)
    }
    return Effect.flatten(creator)
  })
}

function planConnection(events: EventLog, lastEventID: string | undefined) {
  if (lastEventID !== undefined) {
    const outcome = events.resume(lastEventID)
    if (outcome.type === "resync") {
      return {
        initial: [events.allocate(envelope("server.resync", { reason: outcome.reason, lastEventID }))],
        highWaterMark: outcome.highWaterMark,
      }
    }
    return { initial: outcome.frames, highWaterMark: outcome.highWaterMark }
  }

  const connected = events.allocate(envelope("server.connected", {}))
  const outcome = events.resume(connected.id)
  const initial = outcome.type === "replay" ? [connected, ...outcome.frames] : [connected]
  return { initial, highWaterMark: outcome.highWaterMark }
}

function connectStream(
  state: State,
  queue: Subscriber,
  plan: { readonly initial: ReadonlyArray<Frame>; readonly highWaterMark: number },
): Stream.Stream<Frame> {
  return Stream.fromIterable(plan.initial).pipe(
    Stream.concat(
      Stream.fromQueue(queue).pipe(Stream.filter((frame) => sequenceOf(frame.id) > plan.highWaterMark)),
    ),
    Stream.ensuring(Effect.sync(() => state.subscribers.delete(queue))),
  )
}

export interface Interface {
  /**
   * Build the SSE frame stream for one connection. `lastEventID` comes from the
   * `Last-Event-ID` header; `undefined` starts a fresh stream with
   * `server.connected`.
   */
  readonly connect: (lastEventID: string | undefined) => Effect.Effect<Stream.Stream<Frame>>
}

export function make(bus: Bus.Interface): Interface {
  const hub: Hub = {
    bus,
    registry: new Map(),
    creators: new Map(),
    disposed: new Map(),
  }
  hubs.add(hub)

  return {
    connect: (lastEventID) =>
      Effect.gen(function* () {
        // Capture the instance directory eagerly, but defer the registry lookup
        // and queue allocation until the response stream is materialised. The
        // stream runs under the web handler's empty context, so it must not
        // require request-scoped services.
        const instance = yield* InstanceState.context
        return Stream.unwrap(
          Effect.gen(function* () {
            const state = yield* acquire(hub, instance)
            const queue = yield* Queue.unbounded<Frame, Cause.Done>()
            // Registration and the backlog snapshot must be atomic: no event may
            // slip between "start listening" and "read history".
            const plan = yield* Effect.sync(() => {
              state.subscribers.add(queue)
              return planConnection(state.events, lastEventID)
            })
            return connectStream(state, queue, plan)
          }),
        )
      }),
  }
}

export * as EventReplay from "./event-replay"
