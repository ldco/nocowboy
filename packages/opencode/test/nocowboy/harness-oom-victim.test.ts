/**
 * OOM victim selection (ADR-014 follow-up).
 *
 * The supervisor must outlive the product: if the kernel kills the supervisor,
 * nothing restarts the session. So the child is marked +1000 and the supervisor
 * stays at its default score.
 */
import { describe, expect, test } from "bun:test"
import { markOomVictim } from "@/nocowboy/harness/launcher"

describe("markOomVictim", () => {
  test("writes +1000 to the child's oom_score_adj", () => {
    const writes: Array<[string, string]> = []
    const ok = markOomVictim(
      4242,
      (file, value) => {
        writes.push([file, value])
      },
      () => 0,
    )
    expect(ok).toBe(true)
    expect(writes).toEqual([["/proc/4242/oom_score_adj", "1000"]])
  })

  test("a failing write is reported, not thrown", () => {
    const ok = markOomVictim(
      4242,
      () => {
        throw new Error("EPERM")
      },
      () => 0,
    )
    expect(ok).toBe(false)
  })

  test("does not mark a victim when the root guard is installed", () => {
    const writes: Array<[string, string]> = []
    const ok = markOomVictim(
      4242,
      (file, value) => {
        writes.push([file, value])
      },
      () => -1000,
    )
    // The guard exempts NoCowboy from OOM; +1000 here would undo it for the
    // first seconds of every run.
    expect(ok).toBe(false)
    expect(writes).toEqual([])
  })
})
