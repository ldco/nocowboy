/**
 * The pressure watcher's decision table (ADR-013, ADR-014).
 *
 * The old supervisor killed at 85% of the cap. This watcher never kills without
 * a saving reason, and the two thresholds are about *this instance's share*,
 * which is pool/N — not a constant.
 */
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  POLLIN,
  POLLPRI,
  WARN_RATIO,
  decidePressure,
  pollEventsFor,
  readShare,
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

  test("never asks for a save: there is no kill action", () => {
    // ADR-017: the watcher never terminates the product. Past 95 percent it
    // keeps warning and the kernel memory.high throttles the scope instead.
    expect(decidePressure(share * 0.99, share)).toBe("warn")
    expect(decidePressure(share, share)).toBe("warn")
    expect(decidePressure(share * 1.2, share)).toBe("warn")
  })

  test("scales with the share, not a fixed number", () => {
    // 8 GiB is over the share of a 3-instance pool, but harmless with a 1-instance pool.
    expect(decidePressure(8 * GiB, 6 * GiB)).toBe("warn")
    expect(decidePressure(8 * GiB, 16 * GiB)).toBe("none")
  })

  test("never acts on a missing reading", () => {
    expect(decidePressure(Number.NaN, share)).toBe("none")
    expect(decidePressure(share, 0)).toBe("none")
    expect(decidePressure(share, Number.NaN)).toBe("none")
    expect(decidePressure(-1, share)).toBe("none")
  })
})

describe("readShare", () => {
  test("reads the scope's live memory.high, not the share at spawn", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "watch-share-"))
    try {
      fs.writeFileSync(path.join(dir, "memory.high"), `${6 * GiB}\n`)
      // The spawn-time value described the cap before a neighbour rebalanced
      // the slice; the kernel's value is the one that throttles us now.
      expect(readShare(dir, 13 * GiB)).toBe(6 * GiB)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("falls back to the spawn share when the scope has no numeric cap", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "watch-share-"))
    try {
      fs.writeFileSync(path.join(dir, "memory.high"), "max\n")
      expect(readShare(dir, 6 * GiB)).toBe(6 * GiB)
      expect(readShare(undefined, 6 * GiB)).toBe(6 * GiB)
      expect(readShare(path.join(dir, "missing"), 6 * GiB)).toBe(6 * GiB)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
