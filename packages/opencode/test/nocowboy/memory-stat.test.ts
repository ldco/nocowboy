/**
 * Scope resolution for the memory guard.
 *
 * The guard used to read `/sys/fs/cgroup/memory.stat` — the root cgroup, i.e.
 * every process on the machine. On a 30 GiB box that is 8-20 GiB of anon
 * against a sub-gigabyte process, reported once a minute as "memory pressure"
 * (measured 2026-11-11). These tests pin the rule that fixed it: only an
 * isolated harness scope may be read; anything else returns undefined so the
 * caller falls back to RSS.
 */
import { describe, expect, test } from "bun:test"
import { readScopeAnon, selfScopeStatPath } from "@/nocowboy/memory-stat"

const scope = "0::/user.slice/user-1000.slice/user@1000.service/harness.slice/run-p1-i2.scope"
const terminal = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.wezfurlong.wezterm@x.service"

describe("selfScopeStatPath", () => {
  test("reads memory.stat of the harness scope the process lives in", () => {
    expect(selfScopeStatPath(scope)).toBe(
      "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/harness.slice/run-p1-i2.scope/memory.stat",
    )
  })

  test("refuses a shared terminal cgroup", () => {
    expect(selfScopeStatPath(terminal)).toBeUndefined()
  })

  test("refuses the root cgroup", () => {
    expect(selfScopeStatPath("0::/")).toBeUndefined()
  })

  test("refuses an empty or malformed cgroup listing", () => {
    expect(selfScopeStatPath("")).toBeUndefined()
    expect(selfScopeStatPath("garbage")).toBeUndefined()
    expect(selfScopeStatPath("1:name=systemd:/harness.slice/x.scope")).toBeUndefined()
  })

  test("does not match a slice whose name merely ends like the marker", () => {
    // `notharness.slice` must not be mistaken for `harness.slice`.
    expect(selfScopeStatPath("0::/harness.slice.v2/run.scope")).toBeUndefined()
  })
})

describe("readScopeAnon", () => {
  test("returns undefined outside an isolated scope instead of reading a shared cgroup", () => {
    expect(readScopeAnon(terminal)).toBeUndefined()
    expect(readScopeAnon("")).toBeUndefined()
  })

  test("returns undefined when the scope file cannot be read", () => {
    expect(readScopeAnon("0::/harness.slice/does-not-exist.scope")).toBeUndefined()
  })
})
