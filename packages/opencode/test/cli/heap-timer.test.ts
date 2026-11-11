/**
 * No-polling baseline (ADR-013).
 *
 * The process used to arm a one-minute interval unconditionally. Since the
 * background memory watcher is gone, a process that observes nothing must
 * create no timer at all — otherwise "polling is gone" is only a comment.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { Heap } from "@/cli/heap"
import { Flag } from "@nocowboy/core/flag/flag"

afterEach(() => Heap.stop())

describe("Heap timer", () => {
  test("start() without observers and without the snapshot flag arms nothing", () => {
    if (Flag.NOCOWBOY_AUTO_HEAP_SNAPSHOT) {
      // The debug flag deliberately arms the timer; nothing to assert here.
      return
    }
    Heap.stop()
    Heap.start()
    expect(Heap.running()).toBe(false)
  })

  test("a subscriber arms the timer and the last unsubscribe disarms it", () => {
    if (Flag.NOCOWBOY_AUTO_HEAP_SNAPSHOT) return
    Heap.stop()
    const off = Heap.subscribe(() => {})
    expect(Heap.running()).toBe(true)
    off()
    expect(Heap.running()).toBe(false)
  })

  test("two subscribers do not arm two timers, and the first unsubscribe keeps it running", () => {
    if (Flag.NOCOWBOY_AUTO_HEAP_SNAPSHOT) return
    Heap.stop()
    const a = Heap.subscribe(() => {})
    const b = Heap.subscribe(() => {})
    expect(Heap.running()).toBe(true)
    a()
    expect(Heap.running()).toBe(true)
    b()
    expect(Heap.running()).toBe(false)
  })
})
