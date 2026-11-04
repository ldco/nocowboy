import { describe, expect, test } from "bun:test"
import { DaemonWatchdog } from "../../../src/nocowboy/daemon/watchdog"

class FakeClock implements DaemonWatchdog.Clock {
  now = 0
  private next = 0
  private timers = new Map<number, { at: number; callback: () => void }>()

  setTimeout(callback: () => void, ms: number): unknown {
    const id = ++this.next
    this.timers.set(id, { at: this.now + ms, callback })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  advance(ms: number): void {
    this.now += ms
    let fired = true
    while (fired) {
      fired = false
      for (const [id, timer] of [...this.timers]) {
        if (timer.at > this.now) continue
        this.timers.delete(id)
        timer.callback()
        fired = true
      }
    }
  }

  pending(): number {
    return this.timers.size
  }
}

function harness(input: { present?: boolean; busy?: boolean; minutes?: number }) {
  const state = { present: input.present ?? false, busy: input.busy ?? false, shutdowns: 0 }
  const clock = new FakeClock()
  const watchdog = DaemonWatchdog.create({
    timeoutMs: DaemonWatchdog.timeoutMs(input.minutes),
    present: () => state.present,
    busy: () => state.busy,
    shutdown: () => {
      state.shutdowns += 1
    },
    clock,
  })
  return { state, clock, watchdog }
}

describe("D3 — idle daemon self-termination", () => {
  test("timeout resolution: unset and invalid mean 10 minutes, 0 disables", () => {
    expect(DaemonWatchdog.timeoutMs()).toBe(10 * 60_000)
    expect(DaemonWatchdog.timeoutMs(5)).toBe(5 * 60_000)
    expect(DaemonWatchdog.timeoutMs(0)).toBe(0)
    expect(DaemonWatchdog.timeoutMs(-1)).toBe(10 * 60_000)
    expect(DaemonWatchdog.timeoutMs(Number.NaN)).toBe(10 * 60_000)
  })

  test("a client that connects then disconnects causes shutdown after the grace period", () => {
    const { state, clock, watchdog } = harness({ present: false })

    // No client has ever attached: counting starts at startup.
    watchdog.idle()
    expect(watchdog.armed()).toBe(true)

    state.present = true
    watchdog.activity()
    expect(watchdog.armed()).toBe(false)

    // A connected client suppresses the countdown entirely.
    clock.advance(60 * 60_000)
    expect(state.shutdowns).toBe(0)

    state.present = false
    watchdog.idle()
    clock.advance(10 * 60_000 - 1)
    expect(state.shutdowns).toBe(0)

    clock.advance(1)
    expect(state.shutdowns).toBe(1)
  })

  test("an active LiveRun (busy) prevents shutdown and re-arms afterwards", () => {
    const { state, clock, watchdog } = harness({ present: false, busy: true })

    watchdog.idle()
    clock.advance(10 * 60_000)
    expect(state.shutdowns).toBe(0)
    expect(watchdog.armed()).toBe(true)

    state.busy = false
    clock.advance(10 * 60_000)
    expect(state.shutdowns).toBe(1)
  })

  test("an idle timeout of 0 disables self-termination", () => {
    const { state, clock, watchdog } = harness({ present: false, minutes: 0 })

    watchdog.idle()
    expect(watchdog.armed()).toBe(false)
    clock.advance(24 * 60 * 60_000)
    expect(state.shutdowns).toBe(0)
  })

  test("shutdown fires once, not once per pending timer", () => {
    const { state, clock, watchdog } = harness({ present: false })

    watchdog.idle()
    watchdog.idle()
    clock.advance(10 * 60_000)
    clock.advance(10 * 60_000)

    expect(state.shutdowns).toBe(1)
  })
})
