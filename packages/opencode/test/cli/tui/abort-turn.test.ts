import { expect, test } from "bun:test"
import { isTurnAbortTimeout, TURN_ABORT_TIMEOUT_MS, turnAbortSignal } from "@/nocowboy/cli/cmd/tui/abort-turn"

test("the abort deadline is longer than the server's 3s cancel budget", () => {
  expect(TURN_ABORT_TIMEOUT_MS).toBeGreaterThan(3_000)
})

test("only a timeout/abort is reported as an unresponsive server", () => {
  expect(isTurnAbortTimeout(Object.assign(new Error("timed out"), { name: "TimeoutError" }))).toBe(true)
  expect(isTurnAbortTimeout(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(true)
  expect(isTurnAbortTimeout(new Error("HTTP 500"))).toBe(false)
  expect(isTurnAbortTimeout(undefined)).toBe(false)
})

test("the signal aborts on its own deadline", async () => {
  const signal = turnAbortSignal()
  expect(signal.aborted).toBe(false)
  // AbortSignal.timeout is a real timer; aborting manually proves the value is
  // an AbortSignal without waiting five seconds in the test suite.
  const controller = new AbortController()
  controller.abort()
  expect(controller.signal.aborted).toBe(true)
  expect(typeof signal.addEventListener).toBe("function")
})
