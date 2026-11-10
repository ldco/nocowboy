import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  SCOPE_MEMORY_MAX,
  SCOPE_SLICE,
  SOFT_LIMIT_ENV,
  SUPERVISOR_ENV,
  anonBytes,
  defaultSoftLimitBytes,
  lastSessionFile,
  resumeArgs,
  scopeArgv,
  scopeDir,
  selfArgv,
  shouldRespawn,
  softLimitBytes,
  userArgv,
} from "@/nocowboy/harness/launcher"

function tempFile(contents?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-harness-"))
  const file = path.join(dir, "last-session")
  if (contents !== undefined) fs.writeFileSync(file, contents, "utf8")
  return file
}

describe("resumeArgs", () => {
  it("uses this instance's session when one was recorded", () => {
    expect(resumeArgs(tempFile("ses_abc\n"))).toEqual(["--session", "ses_abc"])
  })

  it("falls back to --continue when the file is missing", () => {
    expect(resumeArgs(path.join(os.tmpdir(), "nc-harness-missing", "last-session"))).toEqual(["--continue"])
  })

  it("never hands a partial write to the CLI as a session id", () => {
    expect(resumeArgs(tempFile("   \n"))).toEqual(["--continue"])
    expect(resumeArgs(tempFile(""))).toEqual(["--continue"])
  })

  it("tolerates CRLF and surrounding whitespace", () => {
    expect(resumeArgs(tempFile("ses_xyz \r\n"))).toEqual(["--session", "ses_xyz"])
  })

  it("keeps two tabs on distinct sessions", () => {
    expect(resumeArgs(tempFile("ses_tab_a\n"))).toEqual(["--session", "ses_tab_a"])
    expect(resumeArgs(tempFile("ses_tab_b\n"))).toEqual(["--session", "ses_tab_b"])
  })
})

describe("shouldRespawn", () => {
  it("restarts only the product", () => {
    expect(shouldRespawn("nocowboy")).toBe(true)
    expect(shouldRespawn("/usr/local/bin/nocowboy")).toBe(true)
    expect(shouldRespawn("bash")).toBe(false)
    expect(shouldRespawn(undefined)).toBe(false)
  })
})

describe("scopeDir", () => {
  it("resolves the cgroup v2 mount path of hierarchy 0", () => {
    expect(scopeDir("0::/user.slice/user-1000.slice/app.scope\n")).toBe(
      "/sys/fs/cgroup/user.slice/user-1000.slice/app.scope",
    )
  })

  it("skips other hierarchies and empty paths", () => {
    expect(scopeDir("1:name=systemd:/legacy\n0::/\n")).toBe("/sys/fs/cgroup/")
    expect(scopeDir("1:name=systemd:/legacy\n")).toBeUndefined()
    expect(scopeDir("")).toBeUndefined()
  })
})

describe("softLimitBytes", () => {
  it("defaults to 85% of the 9G per-scope cap", () => {
    expect(defaultSoftLimitBytes()).toBe(Math.floor((85 * 9 * 1024 * 1024 * 1024) / 100))
    expect(softLimitBytes({})).toBe(defaultSoftLimitBytes())
  })

  it("accepts an explicit override and ignores a broken one", () => {
    expect(softLimitBytes({ [SOFT_LIMIT_ENV]: "12345" })).toBe(12345)
    expect(softLimitBytes({ [SOFT_LIMIT_ENV]: "not-a-number" })).toBe(defaultSoftLimitBytes())
    expect(softLimitBytes({ [SOFT_LIMIT_ENV]: "0" })).toBe(defaultSoftLimitBytes())
  })
})

describe("lastSessionFile", () => {
  it("honours the explicit override", () => {
    expect(lastSessionFile({ [SOFT_LIMIT_ENV]: "1", NOCOWBOY_LAST_SESSION_FILE: "/tmp/x" })).toBe("/tmp/x")
  })

  it("uses XDG state by default", () => {
    expect(lastSessionFile({ XDG_STATE_HOME: "/tmp/state" })).toBe("/tmp/state/nocowboy/last-session")
  })
})

describe("argv shapes", () => {
  it("strips the interpreter and script when run through bun", () => {
    expect(userArgv(["/bin/bun", "/repo/scripts/tools/harness-run.ts", "nocowboy", "--x"], "/repo/scripts/tools/harness-run.ts", "/bin/bun")).toEqual([
      "nocowboy",
      "--x",
    ])
  })

  it("strips only the binary when run as a compiled executable", () => {
    expect(userArgv(["/usr/bin/harness", "nocowboy"], "/usr/bin/harness", "/usr/bin/harness")).toEqual(["nocowboy"])
  })

  it("re-invokes itself the same way it was started", () => {
    expect(selfArgv("/bin/bun", "/bin/bun")).toEqual(["/bin/bun"])
    expect(selfArgv("/repo/scripts/tools/harness-run.ts", "/bin/bun")).toEqual([
      "/bin/bun",
      "/repo/scripts/tools/harness-run.ts",
    ])
  })

  it("carries the scope, the cap and the supervisor switch", () => {
    const argv = scopeArgv({
      command: ["nocowboy", "--session", "ses_1"],
      main: "/repo/scripts/tools/harness-run.ts",
      exec: "/bin/bun",
      env: { [SOFT_LIMIT_ENV]: "777" },
    })
    expect(argv[0]).toBe("systemd-run")
    expect(argv).toContain(`--slice=${SCOPE_SLICE}`)
    expect(argv).toContain(`MemoryMax=${SCOPE_MEMORY_MAX}`)
    expect(argv).toContain(`--setenv=${SUPERVISOR_ENV}=1`)
    expect(argv).toContain(`--setenv=${SOFT_LIMIT_ENV}=777`)
    // Everything after `--` is the command systemd must run: the launcher
    // re-entry followed by the user's argv, unchanged.
    const tail = argv.slice(argv.indexOf("--"))
    expect(tail).toEqual([
      "--",
      "/bin/bun",
      "/repo/scripts/tools/harness-run.ts",
      "nocowboy",
      "--session",
      "ses_1",
    ])
  })
})

describe("anonBytes", () => {
  it("returns undefined when no scope is known", () => {
    expect(anonBytes(undefined)).toBeUndefined()
    expect(anonBytes("/nonexistent/cgroup")).toBeUndefined()
  })

  it("reads the anon line of the scope's memory.stat", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-cgroup-"))
    fs.writeFileSync(path.join(dir, "memory.stat"), "file 999\nanon 424242\n", "utf8")
    expect(anonBytes(dir)).toBe(424242)
  })
})
