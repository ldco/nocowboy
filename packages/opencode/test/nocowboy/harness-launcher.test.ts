import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  SCOPE_MEMORY_MAX,
  SCOPE_SLICE,
  SOFT_LIMIT_ENV,
  SUPERVISOR_ARG,
  anonBytes,
  defaultSoftLimitBytes,
  isCompiledMain,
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

  it("strips the interpreter slot a compiled binary reports (Bun 1.3.14)", () => {
    expect(
      userArgv(["bun", "/$bunfs/root/harness-run", "nocowboy", "--help"], "/$bunfs/root/harness-run", "/usr/bin/harness"),
    ).toEqual(["nocowboy", "--help"])
  })

  it("keeps a user command named like the interpreter", () => {
    expect(
      userArgv(["bun", "/$bunfs/root/harness-run", "bun", "script.ts"], "/$bunfs/root/harness-run", "/usr/bin/harness"),
    ).toEqual(["bun", "script.ts"])
  })

  it("recognises a compiled entry by its bundle path, not by main !== exec", () => {
    expect(isCompiledMain("/$bunfs/root/harness-run")).toBe(true)
    expect(isCompiledMain("/repo/scripts/tools/harness-run.ts")).toBe(false)
    // A compiled binary always reports main !== exec, so that comparison says
    // nothing about the entry shape and must not be used as the discriminator.
    expect(isCompiledMain("/home/ldco/.local/lib/no-cowboy/harness-run")).toBe(false)
  })

  it("re-invokes a source entry through the interpreter", () => {
    expect(selfArgv("/repo/scripts/tools/harness-run.ts", "/bin/bun", false)).toEqual([
      "/bin/bun",
      "/repo/scripts/tools/harness-run.ts",
    ])
  })

  it("re-invokes a compiled binary without repeating its bundle path", () => {
    // The bundle path is already implicit in the executable argv; passing it
    // again becomes a user argument that hides the supervisor marker.
    expect(selfArgv("/$bunfs/root/harness-run", "/usr/bin/harness", true)).toEqual(["/usr/bin/harness"])
  })

  it("keeps the supervisor marker first for the compiled re-entry", () => {
    expect(
      userArgv(
        ["bun", "/$bunfs/root/harness-run", SUPERVISOR_ARG, "/bin/echo", "HELLO"],
        "/$bunfs/root/harness-run",
        "/usr/bin/harness",
      ),
    ).toEqual([SUPERVISOR_ARG, "/bin/echo", "HELLO"])
  })

  it("carries the scope, the cap and the supervisor token for a source entry", () => {
    const argv = scopeArgv({
      command: ["nocowboy", "--session", "ses_1"],
      main: "/repo/scripts/tools/harness-run.ts",
      exec: "/bin/bun",
      compiled: false,
      env: { [SOFT_LIMIT_ENV]: "777" },
    })
    expect(argv[0]).toBe("systemd-run")
    expect(argv).toContain(`--slice=${SCOPE_SLICE}`)
    expect(argv).toContain(`MemoryMax=${SCOPE_MEMORY_MAX}`)
    // The per-scope soft limit is the only inherited variable; the supervisor
    // marker is an argv token and must never travel as an env var.
    expect(argv.filter((arg) => arg.startsWith("--setenv="))).toEqual([`--setenv=${SOFT_LIMIT_ENV}=777`])
    // Everything after `--` is the command systemd must run: the launcher
    // re-entry followed by the user's argv, unchanged.
    const tail = argv.slice(argv.indexOf("--"))
    expect(tail).toEqual([
      "--",
      "/bin/bun",
      "/repo/scripts/tools/harness-run.ts",
      SUPERVISOR_ARG,
      "nocowboy",
      "--session",
      "ses_1",
    ])
  })

  it("re-enters a compiled binary as [exec, marker, ...command]", () => {
    const argv = scopeArgv({
      command: ["/bin/echo", "HELLO"],
      main: "/$bunfs/root/harness-run",
      exec: "/home/ldco/.local/lib/no-cowboy/harness-run",
      compiled: true,
      env: { [SOFT_LIMIT_ENV]: "777" },
    })
    const tail = argv.slice(argv.indexOf("--"))
    expect(tail).toEqual(["--", "/home/ldco/.local/lib/no-cowboy/harness-run", SUPERVISOR_ARG, "/bin/echo", "HELLO"])
  })
})

describe("scope re-entry", () => {
  it("enters the scope once instead of recursing scope per level", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-harness-shim-"))
    const countFile = path.join(dir, "calls")
    const shim = path.join(dir, "systemd-run")
    fs.writeFileSync(
      shim,
      [
        "#!/bin/sh",
        // Count invocations; a recursive launcher keeps calling back.
        'count=0',
        '[ -f "' + countFile + '" ] && count=$(cat "' + countFile + '")',
        "count=$((count + 1))",
        'echo "$count" > "' + countFile + '"',
        // Fail loudly instead of hanging if the launcher still recurses.
        'if [ "$count" -gt 3 ]; then echo "shim: recursive scope entry" >&2; exit 97; fi',
        // Standing in for systemd: run the argv after the option terminator.
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "--" ]; then shift; break; fi',
        "  shift",
        "done",
        'exec "$@"',
      ].join("\n") + "\n",
      { mode: 0o755 },
    )

    const entry = path.resolve(import.meta.dir, "../../../../scripts/tools/harness-run.ts")
    const proc = Bun.spawnSync([process.execPath, entry, "/bin/echo", "HELLO"], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    })

    expect(proc.stderr.toString()).not.toContain("recursive scope entry")
    expect(proc.exitCode).toBe(0)
    expect(proc.stdout.toString()).toContain("HELLO")
    expect(fs.readFileSync(countFile, "utf8").trim()).toBe("1")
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
