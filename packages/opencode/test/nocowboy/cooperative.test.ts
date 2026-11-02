import { describe, expect, test } from "bun:test"
import { runInChunks, yieldToLoop } from "../../src/nocowboy/cooperative"

describe("cooperative background work", () => {
  test("yields between chunks so other event-loop callbacks keep running", async () => {
    let ticks = 0
    let running = true
    const heartbeat = () => {
      ticks += 1
      if (running) setImmediate(heartbeat)
    }
    setImmediate(heartbeat)
    const order: number[] = []

    try {
      const { results, stats } = await runInChunks(
        Array.from({ length: 40 }, (_, index) => index),
        (value) => {
          // Synchronous work per item: without the yield between chunks the
          // timer would starve for the whole run.
          order.push(value)
          return value * 2
        },
        {
          chunkSize: 4,
          onChunk: ({ done }) => {
            // Reaching the end of a chunk is the observable yield boundary.
            expect(done % 4).toBe(0)
          },
        },
      )

      expect(results).toHaveLength(40)
      expect(results[39]).toBe(78)
      expect(order).toEqual(Array.from({ length: 40 }, (_, index) => index))
      expect(stats).toEqual({ processed: 40, chunks: 10, stopped: false })
      // Each yield between chunks is one turn for the heartbeat.
      expect(ticks).toBeGreaterThanOrEqual(stats.chunks - 1)
    } finally {
      running = false
    }
  })

  test("supports cancellation between chunks and a custom yield", async () => {
    let yielded = 0
    const { results, stats } = await runInChunks(
      Array.from({ length: 20 }, (_, index) => index),
      (value) => value,
      {
        chunkSize: 5,
        yield: async () => {
          yielded += 1
        },
        shouldStop: () => yielded >= 2,
      },
    )

    // Two completed chunks, then the third chunk observes the stop flag.
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(stats).toEqual({ processed: 10, chunks: 2, stopped: true })
    expect(yielded).toBe(2)
  })

  test("yieldToLoop resolves on a later turn", async () => {
    let after = false
    const task = yieldToLoop().then(() => {
      after = true
    })
    expect(after).toBe(false)
    await task
    expect(after).toBe(true)
  })
})
