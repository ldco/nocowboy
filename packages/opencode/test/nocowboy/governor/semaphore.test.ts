// The heavy-command semaphore: at most K at once, the rest queue, and every
// wait is recorded. Time is injected so the assertions are exact and do not
// depend on wall-clock sleeps.

import { describe, expect, it } from "bun:test"
import { createSemaphore } from "../../../src/nocowboy/governor/semaphore"

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe("governor/semaphore", () => {
  it("admits K callers and records the wait of the queued rest", async () => {
    let time = 1_000
    const semaphore = createSemaphore(2, { now: () => time })
    const first = await semaphore.acquire({ label: "bun test", item: "alpha" })
    const second = await semaphore.acquire({ label: "bun typecheck", item: "beta" })
    expect(semaphore.stats()).toMatchObject({ limit: 2, active: 2, queued: 0 })

    let queued = false
    const pending = semaphore.acquire({
      label: "bun run audit",
      item: "gamma",
      onQueued: () => {
        queued = true
      },
    })
    expect(queued).toBe(true)
    expect(semaphore.stats()).toMatchObject({ active: 2, queued: 1 })

    time += 25
    first.release()
    const third = await pending
    expect(third.waitMs).toBe(25)
    expect(semaphore.stats()).toMatchObject({ active: 2, queued: 0, waitedCalls: 1, totalWaitMs: 25 })
    expect(semaphore.stats().waits[0]).toMatchObject({ label: "bun run audit", item: "gamma", waitMs: 25 })

    second.release()
    third.release()
    expect(semaphore.stats()).toMatchObject({ active: 0 })
  })

  it("never exceeds K with eight concurrent callers", async () => {
    const semaphore = createSemaphore(3)
    let active = 0
    let peak = 0
    const permits: Array<{ waitMs: number; release(): void }> = []

    const tasks = Array.from({ length: 8 }, (_, index) =>
      semaphore.acquire({ label: `job-${index}` }).then((permit) => {
        active += 1
        peak = Math.max(peak, active)
        permits.push(permit)
      }),
    )

    await flush()
    expect(peak).toBe(3)
    expect(semaphore.stats()).toMatchObject({ active: 3, queued: 5 })

    while (permits.length > 0) {
      const permit = permits.shift()
      if (permit) {
        active -= 1
        permit.release()
      }
      await flush()
    }
    await Promise.all(tasks)
    expect(peak).toBe(3)
    expect(semaphore.stats()).toMatchObject({ active: 0, queued: 0 })
  })

  it("removes an aborted waiter without consuming a slot", async () => {
    const semaphore = createSemaphore(1)
    const held = await semaphore.acquire({ label: "first" })
    const controller = new AbortController()
    const pending = semaphore.acquire({ label: "aborted", signal: controller.signal })
    expect(semaphore.stats().queued).toBe(1)

    controller.abort()
    await expect(pending).rejects.toThrow(/aborted/)
    expect(semaphore.stats()).toMatchObject({ active: 1, queued: 0 })

    held.release()
    expect(semaphore.stats()).toMatchObject({ active: 0, queued: 0 })
  })

  it("applies a lower limit without killing running holders", async () => {
    const semaphore = createSemaphore(3)
    const held = await Promise.all([
      semaphore.acquire({ label: "a" }),
      semaphore.acquire({ label: "b" }),
      semaphore.acquire({ label: "c" }),
    ])
    semaphore.setLimit(1)
    expect(semaphore.stats()).toMatchObject({ limit: 1, active: 3 })

    const next = semaphore.acquire({ label: "d" })
    expect(semaphore.stats().queued).toBe(1)
    held[0]?.release()
    held[1]?.release()
    await flush()
    // Active is still 2 (>= 1), so the queued caller must keep waiting.
    expect(semaphore.stats().queued).toBe(1)
    held[2]?.release()
    const last = await next
    expect(last.waitMs).toBeGreaterThanOrEqual(0)
    last.release()
  })
})
