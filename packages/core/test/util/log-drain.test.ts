/**
 * Shutdown must not lose the line that says why it happened.
 *
 * The TUI writes "shutting down tui thread" (reason + signal) and then exits;
 * the rotating file sink buffers, so without a bounded drain that reason was
 * absent from the log on 2026-11-12 and the death was undiagnosable.
 */
import { describe, expect, test } from "bun:test"
import { drainStream } from "../../src/util/log"

describe("drainStream", () => {
  test("waits for the sink to finish flushing", async () => {
    let flushed = false
    await drainStream(
      {
        end(callback) {
          setTimeout(() => {
            flushed = true
            callback()
          }, 5)
        },
      },
      1_000,
    )
    expect(flushed).toBe(true)
  })

  test("gives up at the timeout when the sink never calls back", async () => {
    const started = Date.now()
    await drainStream({ end() {} }, 25)
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(20)
    expect(elapsed).toBeLessThan(1_000)
  })

  test("treats a throwing sink as finished", async () => {
    await drainStream(
      {
        end() {
          throw new Error("stream already closed")
        },
      },
      1_000,
    )
  })

  test("returns immediately without a sink", async () => {
    await drainStream(undefined, 10)
  })
})
