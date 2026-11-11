/**
 * HARNESS_TRACE diagnostics (ADR-013/014 review follow-up).
 *
 * The trace is the only artifact left after a crashed run, so the rules are
 * simple and tested: off by default, no file access when off, one JSON line per
 * event when on, never throw.
 */
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { TRACE_ENV, trace, traceEnabled, tracePath } from "@/nocowboy/harness/trace"

const dirs: string[] = []
function tempState(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-trace-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe("traceEnabled", () => {
  test("is off unless the flag is a truthy value", () => {
    expect(traceEnabled({})).toBe(false)
    expect(traceEnabled({ [TRACE_ENV]: "" })).toBe(false)
    expect(traceEnabled({ [TRACE_ENV]: "0" })).toBe(false)
    expect(traceEnabled({ [TRACE_ENV]: "false" })).toBe(false)
    expect(traceEnabled({ [TRACE_ENV]: "1" })).toBe(true)
    expect(traceEnabled({ [TRACE_ENV]: "true" })).toBe(true)
  })
})

describe("tracePath", () => {
  test("lives under the XDG state dir", () => {
    expect(tracePath({ XDG_STATE_HOME: "/tmp/state" })).toBe("/tmp/state/nocowboy/harness-trace.log")
  })
})

describe("trace", () => {
  test("writes nothing when disabled", () => {
    const state = tempState()
    trace("start", { poolBytes: 1 }, { XDG_STATE_HOME: state })
    expect(fs.existsSync(path.join(state, "nocowboy", "harness-trace.log"))).toBe(false)
  })

  test("appends one JSON line per event when enabled", () => {
    const state = tempState()
    const env = { XDG_STATE_HOME: state, [TRACE_ENV]: "1" }
    trace("start", { poolBytes: 16 }, env)
    trace("rebalance", { instances: 2, highBytes: 8 }, env)
    const lines = fs
      .readFileSync(path.join(state, "nocowboy", "harness-trace.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(lines.map((line) => line.event)).toEqual(["start", "rebalance"])
    expect(lines[0].poolBytes).toBe(16)
    expect(lines[1].instances).toBe(2)
    expect(typeof lines[0].ts).toBe("string")
    expect(typeof lines[0].pid).toBe("number")
  })

  test("an unwritable state dir never throws", () => {
    expect(() => trace("start", {}, { XDG_STATE_HOME: "/proc/nope", [TRACE_ENV]: "1" })).not.toThrow()
  })
})
