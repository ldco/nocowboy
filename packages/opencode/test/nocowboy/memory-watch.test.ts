/**
 * The pressure watcher's decision table (ADR-013, ADR-014).
 *
 * The old supervisor killed at 85% of the cap. This watcher never kills without
 * a saving reason, and the two thresholds are about *this instance's share*,
 * which is pool/N — not a constant.
 */
import { describe, expect, test } from "bun:test"
import {
  POLLIN,
  POLLPRI,
  SAVE_RATIO,
  WARN_RATIO,
  decidePressure,
  pollEventsFor,
} from "@/nocowboy/harness/memory-watch"

const GiB = 1024 * 1024 * 1024

describe("decidePressure", () => {
  const share = 6 * GiB

  test("does nothing below the warning threshold", () => {
    expect(decidePressure(4 * GiB, share)).toBe("none")
    expect(decidePressure(share * 0.949, share)).toBe("none")
  })

  test("warns well before the share is exhausted", () => {
    expect(WARN_RATIO).toBe(0.95)
    expect(decidePressure(share * 0.95, share)).toBe("warn")
    expect(decidePressure(share * 0.98, share)).toBe("warn")
  })

  test("saves only at the last moment", () => {
    expect(SAVE_RATIO).toBe(0.99)
    expect(decidePressure(share * 0.99, share)).toBe("save")
    expect(decidePressure(share, share)).toBe("save")
    expect(decidePressure(share * 1.2, share)).toBe("save")
  })

  test("scales with the share, not a fixed number", () => {
    // 8 GiB is over the share of a 3-instance pool, but harmless with a 1-instance pool.
    expect(decidePressure(8 * GiB, 6 * GiB)).toBe("save")
    expect(decidePressure(8 * GiB, 16 * GiB)).toBe("none")
  })

  test("never acts on a missing reading", () => {
    expect(decidePressure(Number.NaN, share)).toBe("none")
    expect(decidePressure(share, 0)).toBe("none")
    expect(decidePressure(share, Number.NaN)).toBe("none")
    expect(decidePressure(-1, share)).toBe("none")
  })
})

describe("pollEventsFor", () => {
  test("PSI is priority-readable, a pidfd is readable on exit", () => {
    // asm-generic/poll.h: POLLIN=1, POLLPRI=2. A previous revision used 8
    // (POLLERR) for POLLPRI, so PSI never woke the watcher.
    expect(POLLPRI).toBe(0x0002)
    expect(POLLIN).toBe(0x0001)
    expect(pollEventsFor(0)).toBe(POLLPRI)
    expect(pollEventsFor(1)).toBe(POLLIN)
    expect(pollEventsFor(7)).toBe(POLLIN)
  })
})
