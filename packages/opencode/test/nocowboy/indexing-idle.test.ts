import { afterEach, describe, expect, test } from "bun:test"
import { IndexingWorker } from "../../src/nocowboy/indexing-worker-client"
import { tmpdir } from "../fixture/fixture"

const envKey = "NOCOWBOY_INDEXING_IDLE_MS"
const original = process.env[envKey]

afterEach(async () => {
  await IndexingWorker.shutdown().catch(() => undefined)
  if (original === undefined) delete process.env[envKey]
  else process.env[envKey] = original
})

function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = () => {
      const value = read()
      if (value !== undefined) {
        resolve(value)
        return
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("timed out waiting for the idle worker"))
        return
      }
      setTimeout(tick, 20)
    }
    tick()
  })
}

describe("idle indexing workers", () => {
  test("release their manager and database, then rehydrate on the next request", async () => {
    await IndexingWorker.shutdown()
    process.env[envKey] = "40"

    await using tmp = await tmpdir()
    const failures: unknown[] = []
    const idleEvents: { key: string; released: boolean; reason: string }[] = []
    const engine = IndexingWorker.create(tmp.path, tmp.path, {
      status() {},
      telemetry() {},
      warning() {},
      log() {},
      idle(event) {
        idleEvents.push(event)
      },
      failure(err) {
        failures.push(err)
      },
    })

    const status = await engine.init({ enabled: false, embedderProvider: "openai" })
    expect(status.state).toBe("Disabled")

    const idle = await waitFor(() => idleEvents[0])
    expect(idle.key).toBe(`${tmp.path}\0${tmp.path}`)
    expect(idle.released).toBe(true)
    expect(idle.reason).toBe("idle")

    // The manager was actually disposed: a follow-up search must lazily
    // rebuild it instead of hitting a dead handle.
    const results = await engine.search("anything")
    expect(results).toEqual([])
    expect(failures).toEqual([])

    await engine.dispose()
  }, 10_000)
})
