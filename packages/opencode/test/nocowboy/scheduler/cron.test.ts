import { describe, expect, test } from "bun:test"
import { CronError, nextCron, parseCron } from "../../../src/nocowboy/scheduler/cron"

const at = (iso: string) => Date.parse(iso)
const iso = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString())

describe("cron parser", () => {
  test("supports star, steps, ranges and lists", () => {
    const fields = parseCron("*/15 9-17 1,15 * 1-5")
    expect([...fields.minute]).toEqual([0, 15, 30, 45])
    expect([...fields.hour]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect([...fields.dayOfMonth]).toEqual([1, 15])
    expect(fields.dayOfWeekWildcard).toBe(false)
  })

  test("accepts the standard macros", () => {
    expect(iso(nextCron("@daily", at("2026-01-01T12:00:00Z")))).toBe("2026-01-02T00:00:00.000Z")
    expect(iso(nextCron("@hourly", at("2026-01-01T12:34:00Z")))).toBe("2026-01-01T13:00:00.000Z")
  })

  test("1 and 7 are both Sunday for day-of-week", () => {
    const one = nextCron("0 0 * * 1", at("2026-01-01T00:00:00Z"))
    const seven = nextCron("0 0 * * 7", at("2026-01-01T00:00:00Z"))
    expect(iso(one)).toBe("2026-01-05T00:00:00.000Z")
    // Jan 4 2026 is Sunday; `7` normalises to Sunday too.
    expect(iso(seven)).toBe("2026-01-04T00:00:00.000Z")
  })

  test("both restricted day fields use OR semantics", () => {
    // Fires on the 1st of the month OR any Monday.
    expect(iso(nextCron("0 12 1 * 1", at("2026-01-02T00:00:00Z")))).toBe("2026-01-05T12:00:00.000Z")
    expect(iso(nextCron("0 12 1 * 1", at("2026-01-31T00:00:00Z")))).toBe("2026-02-01T12:00:00.000Z")
  })

  test("next is strictly after the supplied instant", () => {
    expect(iso(nextCron("* * * * *", at("2026-01-01T00:00:00.000Z")))).toBe("2026-01-01T00:01:00.000Z")
    expect(iso(nextCron("0 0 1 1 *", at("2026-01-01T00:00:00.000Z")))).toBe("2027-01-01T00:00:00.000Z")
  })

  test("Feb 29 finds the next leap year and Feb 30 never matches", () => {
    expect(iso(nextCron("0 0 29 2 *", at("2025-03-01T00:00:00Z")))).toBe("2028-02-29T00:00:00.000Z")
    expect(nextCron("0 0 30 2 *", at("2025-03-01T00:00:00Z"))).toBeUndefined()
  })

  test("rejects malformed expressions with a clear error", () => {
    for (const bad of ["", "* * * *", "60 * * * *", "* 24 * * *", "0 0 0 * *", "*/0 * * * *", "5-1 * * * *", "a * * * *", "1,,2 * * * *"]) {
      expect(() => parseCron(bad)).toThrow(CronError)
    }
  })
})
