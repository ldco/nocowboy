import { afterEach, describe, expect, test } from "bun:test"
import { Bus } from "../../src/bus"
import { BusEvent } from "../../src/bus/bus-event"
import { AppRuntime } from "../../src/effect/app-runtime"
import { InstanceRef } from "../../src/effect/instance-ref"
import { Server } from "../../src/server/server"
import {
  CAPACITY_ENV,
  createEventLog,
  heartbeatStream,
  type Frame,
  type ResumeOutcome,
} from "../../src/server/routes/instance/httpapi/event-replay"
import { EventPaths } from "../../src/server/routes/instance/httpapi/groups/event"
import * as Log from "@nocowboy/core/util/log"
import { Duration, Effect, Schema, Stream } from "effect"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir, withTestInstance } from "../fixture/fixture"

void Log.init({ print: false })

const Probe = BusEvent.define("test.event.resume", Schema.Struct({ n: Schema.Number }))

type ParsedFrame = {
  readonly id?: string
  readonly event?: string
  readonly data: { readonly id?: string; readonly type: string; readonly properties?: Record<string, unknown> }
}

function app() {
  return Server.Default().app
}

function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>, delay = 5_000) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("timed out waiting for event")), delay)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

function parseFrame(raw: string): ParsedFrame {
  let id: string | undefined
  let event: string | undefined
  const data: Array<string> = []
  for (const line of raw.split("\n")) {
    if (line.startsWith("id:")) id = line.slice(3).trim()
    else if (line.startsWith("event:")) event = line.slice(6).trim()
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
  }
  if (data.length === 0) throw new Error(`SSE frame has no data: ${raw}`)
  return { id, event, data: JSON.parse(data.join("\n")) }
}

class SseClient {
  private buffer = ""
  private readonly decoder = new TextDecoder()

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  async next(delay = 5_000): Promise<ParsedFrame> {
    while (true) {
      const boundary = this.buffer.indexOf("\n\n")
      if (boundary >= 0) {
        const raw = this.buffer.slice(0, boundary)
        this.buffer = this.buffer.slice(boundary + 2)
        if (raw.trim() === "") continue
        return parseFrame(raw)
      }
      const chunk = await readChunk(this.reader, delay)
      if (chunk.done || !chunk.value) throw new Error("event stream closed")
      this.buffer += this.decoder.decode(chunk.value, { stream: true })
    }
  }

  async until(predicate: (frame: ParsedFrame) => boolean, delay = 5_000): Promise<ParsedFrame> {
    const end = Date.now() + delay
    while (true) {
      const remaining = end - Date.now()
      if (remaining <= 0) throw new Error("timed out waiting for matching event")
      const frame = await this.next(remaining)
      if (predicate(frame)) return frame
    }
  }

  async close() {
    await this.reader.cancel()
  }
}

async function connect(directory: string, lastEventID?: string) {
  const headers: Record<string, string> = { "x-nocowboy-directory": directory }
  if (lastEventID !== undefined) headers["Last-Event-ID"] = lastEventID
  const response = await app().request(EventPaths.event, { headers })
  if (response.status !== 200) throw new Error(`event stream returned ${response.status}: ${await response.text()}`)
  if (!response.body) throw new Error("missing response body")
  return new SseClient(response.body.getReader())
}

async function publishProbe(directory: string, n: number) {
  await withTestInstance({
    directory,
    fn: async (ctx) => {
      await AppRuntime.runPromise(
        Bus.Service.use((bus) => bus.publish(Probe, { n }, { id: `probe-${n}` })).pipe(
          Effect.provideService(InstanceRef, ctx),
        ),
      )
    },
  })
}

const isProbe = (frame: ParsedFrame) => frame.data.type === Probe.type

function probeIDs(frames: ReadonlyArray<ParsedFrame>) {
  return frames.map((frame) => frame.data.id)
}

function idSequence(id: string | undefined): number {
  if (id === undefined) throw new Error("missing SSE event id")
  const index = id.lastIndexOf("-")
  const sequence = Number(id.slice(index + 1))
  if (index <= 0 || !Number.isSafeInteger(sequence)) throw new Error(`invalid SSE event id: ${id}`)
  return sequence
}

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("event resume", () => {
  test("assigns a monotonic id to every SSE event", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const client = await connect(tmp.path)
    try {
      const connected = await client.next()
      expect(connected.data).toMatchObject({ type: "server.connected", properties: {} })
      expect(connected.id).toBeDefined()

      await publishProbe(tmp.path, 1)
      await publishProbe(tmp.path, 2)
      const first = await client.until((frame) => frame.data.id === "probe-1")
      const second = await client.until((frame) => frame.data.id === "probe-2")

      const ids = [connected.id, first.id, second.id].map(idSequence)
      expect(Number.isSafeInteger(ids[0])).toBe(true)
      expect(ids[1]).toBeGreaterThan(ids[0])
      expect(ids[2]).toBeGreaterThan(ids[1])
    } finally {
      await client.close()
    }
  })

  test("replays missed events exactly once and in order from Last-Event-ID", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const first = await connect(tmp.path)
    const connected = await first.next()
    expect(connected.data.type).toBe("server.connected")
    expect(connected.id).toBeDefined()

    // Reading the live frames proves the events reached the replay buffer
    // before the resume request below.
    await publishProbe(tmp.path, 1)
    await publishProbe(tmp.path, 2)
    await publishProbe(tmp.path, 3)
    await first.until((frame) => frame.data.id === "probe-1")
    await first.until((frame) => frame.data.id === "probe-2")
    await first.until((frame) => frame.data.id === "probe-3")
    await first.close()

    const resumed = await connect(tmp.path, connected.id)
    try {
      const replayed: Array<ParsedFrame> = []
      while (replayed.length < 3) {
        const frame = await resumed.next()
        if (isProbe(frame)) replayed.push(frame)
      }
      expect(probeIDs(replayed)).toEqual(["probe-1", "probe-2", "probe-3"])
      expect(replayed.every((frame) => frame.id !== undefined)).toBe(true)

      await publishProbe(tmp.path, 4)
      const observed = probeIDs(replayed) as Array<string | undefined>
      let live: ParsedFrame
      while (true) {
        live = await resumed.next()
        if (!isProbe(live)) continue
        observed.push(live.data.id)
        if (live.data.id === "probe-4") break
      }
      expect(observed).toEqual(["probe-1", "probe-2", "probe-3", "probe-4"])
      expect(live.data).toMatchObject({ id: "probe-4", type: Probe.type, properties: { n: 4 } })

      const ids = [...replayed, live].map((frame) => idSequence(frame.id))
      for (let index = 1; index < ids.length; index += 1) {
        expect(ids[index]).toBeGreaterThan(ids[index - 1])
      }
    } finally {
      await resumed.close()
    }
  })

  test("reports buffer overflow with an explicit resync instead of dropping events", async () => {
    const previous = process.env[CAPACITY_ENV]
    process.env[CAPACITY_ENV] = "2"
    try {
      await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
      const first = await connect(tmp.path)
      const connected = await first.next()
      expect(connected.data.type).toBe("server.connected")
      expect(connected.id).toBeDefined()

      await publishProbe(tmp.path, 1)
      await publishProbe(tmp.path, 2)
      await publishProbe(tmp.path, 3)
      await first.until((frame) => frame.data.id === "probe-1")
      await first.until((frame) => frame.data.id === "probe-2")
      await first.until((frame) => frame.data.id === "probe-3")
      await first.close()

      const resumed = await connect(tmp.path, connected.id)
      try {
        const resync = await resumed.until((frame) => frame.data.type === "server.resync")
        expect(resync.id).toBeDefined()
        expect(resync.data.properties).toMatchObject({ reason: "overflow", lastEventID: connected.id })

        await publishProbe(tmp.path, 4)
        const live = await resumed.until((frame) => frame.data.id === "probe-4")
        expect(live.data).toMatchObject({ id: "probe-4", type: Probe.type, properties: { n: 4 } })
        expect(idSequence(live.id)).toBeGreaterThan(idSequence(resync.id))
      } finally {
        await resumed.close()
      }
    } finally {
      if (previous === undefined) delete process.env[CAPACITY_ENV]
      else process.env[CAPACITY_ENV] = previous
    }
  })

  test("does not store heartbeat frames produced by the live heartbeat stream", async () => {
    const log = createEventLog(4, "heartbeat-generation")
    const beats = await Effect.runPromise(
      heartbeatStream(log, Duration.millis(5)).pipe(Stream.take(1), Stream.runCollect),
    )
    expect(beats).toHaveLength(1)
    const beat = Array.from(beats)[0]
    if (!beat) throw new Error("heartbeat stream emitted nothing")
    expect(beat.id).toBeDefined()
    expect(beat.data).toMatchObject({ type: "server.heartbeat" })

    // A regression from `allocate` to `append` in the real producer would make
    // this grow and would put the heartbeat after `beat.id` in the buffer.
    expect(log.size()).toBe(0)

    const stored = log.append({ id: "event-1", type: Probe.type, properties: { n: 1 } })
    expect(idSequence(beat.id)).toBe(idSequence(stored.id) - 1)

    const outcome = log.resume(beat.id)
    expect(outcome.type).toBe("replay")
    if (outcome.type !== "replay") throw new Error("expected replay")
    expect(outcome.frames.map((frame) => frame.id)).toEqual([stored.id])
    expect(outcome.frames.some((frame) => (frame.data as { type?: string }).type === "server.heartbeat")).toBe(false)
  })

  test("rejects Last-Event-ID from a previous buffer generation", () => {
    const previous = createEventLog(4, "generation-one")
    const stale = previous.append({ id: "stale", type: Probe.type, properties: { n: 1 } })

    const current = createEventLog(4, "generation-two")
    current.append({ id: "fresh-1", type: Probe.type, properties: { n: 1 } })
    current.append({ id: "fresh-2", type: Probe.type, properties: { n: 2 } })

    // The stale id has sequence 1, which is inside the current range, so only
    // the generation token can distinguish the epochs.
    expect(current.resume(stale.id)).toMatchObject({ type: "resync", reason: "unknown" })
  })

  test("keeps the replay buffer bounded by evicting the oldest events", () => {
    const log = createEventLog(3)
    const frames: Array<Frame> = []
    for (let n = 1; n <= 5; n += 1) {
      frames.push(log.append({ id: `event-${n}`, type: Probe.type, properties: { n } }))
    }

    expect(log.size()).toBe(3)
    expect(log.highWaterMark()).toBe(5)

    const oldest = frames[0]
    const lastEvicted = frames[1]
    if (!oldest || !lastEvicted) throw new Error("missing frames")

    expect(log.resume(oldest.id).type).toBe("resync")
    const overflow = log.resume(oldest.id) as Extract<ResumeOutcome, { type: "resync" }>
    expect(overflow.reason).toBe("overflow")

    const outcome = log.resume(lastEvicted.id)
    expect(outcome.type).toBe("replay")
    if (outcome.type !== "replay") throw new Error("expected replay")
    expect(outcome.frames.map((frame) => idSequence(frame.id))).toEqual(
      frames.slice(2).map((frame) => idSequence(frame.id)),
    )
    expect(log.evictedThrough()).toBe(idSequence(lastEvicted.id))
  })

  test("treats unknown Last-Event-ID values as an explicit resync", () => {
    const log = createEventLog(4)
    log.append({ type: Probe.type, properties: { n: 1 } })

    const malformed = log.resume("not-an-id") as Extract<ResumeOutcome, { type: "resync" }>
    expect(malformed).toMatchObject({ type: "resync", reason: "unknown" })

    const future = log.resume("9999") as Extract<ResumeOutcome, { type: "resync" }>
    expect(future).toMatchObject({ type: "resync", reason: "unknown" })
  })
})
