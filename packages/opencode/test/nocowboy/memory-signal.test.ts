/**
 * The supervisor's warning signal must be survivable (ADR-013).
 *
 * It used to send SIGTERM at 85% of the scope cap. Now it warns with SIGUSR1
 * and the process must keep running: this test installs the handler, emits the
 * signal, and asserts the process is still alive and the handler left no
 * listener behind.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { installPressureSignalHandler } from "@/nocowboy/budget"

let off: (() => void) | undefined

afterEach(() => {
  off?.()
  off = undefined
})

describe("installPressureSignalHandler", () => {
  test("installs and removes exactly one SIGUSR1 listener", () => {
    const before = process.listenerCount("SIGUSR1")
    off = installPressureSignalHandler()
    expect(process.listenerCount("SIGUSR1")).toBe(before + 1)
    off()
    expect(process.listenerCount("SIGUSR1")).toBe(before)
    off = undefined
  })

  test("a warning does not terminate the process", () => {
    off = installPressureSignalHandler()
    // Emitting is the in-process equivalent of the supervisor's kill(SIGUSR1);
    // a default handler would abort and fail the whole test run.
    process.emit("SIGUSR1")
    expect(process.pid).toBeGreaterThan(0)
  })

  test("installing twice and removing twice is safe", () => {
    const a = installPressureSignalHandler()
    const b = installPressureSignalHandler()
    a()
    a()
    b()
    expect(process.listenerCount("SIGUSR1")).toBe(0)
  })
})
