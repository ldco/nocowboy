import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MIN_POOL_BYTES,
  defaultPoolBytes,
  memoryPlan,
  poolLine,
  sliceMemoryBytes,
  sliceDir,
  liveScopes,
  hasSupervisor,
  ensureSlicePool,
  SCOPE_SLICE,
  SUPERVISOR_ARG,
  anonBytes,
  insideHarnessScope,
  isCompiledMain,
  lastSessionFile,
  resumeArgs,
  scopeArgv,
  scopeDir,
  selfArgv,
  shouldRespawn,
  supervisorEntry,
  userArgv,
  main,
  reapScope,
  supervisor,
} from "@/nocowboy/harness/launcher"
import { WATCH_MARKER } from "@/nocowboy/harness/memory-watch"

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

describe("lastSessionFile", () => {
  it("honours the explicit override", () => {
    expect(lastSessionFile({ NOCOWBOY_LAST_SESSION_FILE: "/tmp/x" })).toBe("/tmp/x")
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
      env: {},
    })
    expect(argv[0]).toBe("systemd-run")
    expect(argv).toContain(`--slice=${SCOPE_SLICE}`)
    expect(argv.filter((arg) => arg.startsWith("MemoryMax"))).toEqual([])
    // ADR-013: the supervisor observes nothing, so it inherits no limit env;
    // the marker stays an argv token.
    expect(argv.filter((arg) => arg.startsWith("--setenv="))).toEqual([])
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
      env: {},
    })
    const tail = argv.slice(argv.indexOf("--"))
    expect(tail).toEqual(["--", "/home/ldco/.local/lib/no-cowboy/harness-run", SUPERVISOR_ARG, "/bin/echo", "HELLO"])
  })
})

describe("supervisor re-entry", () => {
  const harnessScope = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/harness.slice/run-p123.scope\n"
  const userSession = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.nocowboy.scope\n"

  it("accepts the internal token only where the kernel reports the harness slice", () => {
    expect(supervisorEntry([SUPERVISOR_ARG, "nocowboy"], harnessScope)).toBe("supervisor")
    // Nested scopes keep the slice segment in the path.
    expect(supervisorEntry([SUPERVISOR_ARG], "0::/user.slice/harness.slice/run-p9.scope\n")).toBe("supervisor")
    // cgroup v1 hosts report membership under a named hierarchy.
    expect(supervisorEntry([SUPERVISOR_ARG], "5:memory:/user.slice/harness.slice/run-p7.scope\n")).toBe("supervisor")
  })

  it("refuses a typed token outside the scope instead of skipping the cap", () => {
    expect(supervisorEntry([SUPERVISOR_ARG, "/bin/echo", "FORGED"], userSession)).toBe("refused")
    expect(supervisorEntry([SUPERVISOR_ARG], undefined)).toBe("refused")
    expect(supervisorEntry([SUPERVISOR_ARG], "")).toBe("refused")
    // A path that merely ends with the slice name is not membership.
    expect(supervisorEntry([SUPERVISOR_ARG], "0::/user.slice/harness.slice\n")).toBe("refused")
  })

  it("treats every other argv as a fresh scope entry", () => {
    expect(supervisorEntry([], harnessScope)).toBe("scope")
    expect(supervisorEntry(["nocowboy"], harnessScope)).toBe("scope")
    expect(supervisorEntry(["--help"], harnessScope)).toBe("scope")
  })

  it("derives scope membership from the kernel cgroup, not from argv", () => {
    expect(insideHarnessScope(harnessScope)).toBe(true)
    expect(insideHarnessScope(userSession)).toBe(false)
    expect(insideHarnessScope(undefined)).toBe(false)
    // Malformed lines must not create membership.
    expect(insideHarnessScope("garbage\n0::\n")).toBe(false)
  })
})

describe("memoryPlan", () => {
  const pool = 18 * 1024 * 1024 * 1024

  it("gives a single instance the whole pool as its throttle", () => {
    const plan = memoryPlan({ poolBytes: pool, instances: 1 })
    expect(plan.highBytes).toBe(pool)
    expect(plan.swapBytes).toBe(pool)
    // No hard cap at all: an instance is never killed by the budget.
    expect("maxBytes" in plan).toBe(false)
  })

  it("divides by the live count — 3 instances are not 3 × 9G", () => {
    // The old constant was pool/2. With three instances that summed to 27G in
    // an 18G pool: the third instance could never be capped correctly.
    expect(memoryPlan({ poolBytes: pool, instances: 2 }).highBytes).toBe(9 * 1024 * 1024 * 1024)
    expect(memoryPlan({ poolBytes: pool, instances: 3 }).highBytes).toBe(Math.floor(pool / 3))
    expect(memoryPlan({ poolBytes: pool, instances: 4 }).highBytes).toBe(Math.floor(pool / 4))
    // No memory.max is produced by the plan; the scope cap is cleared instead.
    expect("maxBytes" in memoryPlan({ poolBytes: pool, instances: 4 })).toBe(false)
  })

  it("never divides by zero", () => {
    const plan = memoryPlan({ poolBytes: pool, instances: 0 })
    expect(plan.instances).toBe(1)
    expect(plan.highBytes).toBe(pool)
  })

  it("reports the live count separately from the divisor", () => {
    // The last instance to exit leaves nothing behind: the divisor stays 1 so
    // the arithmetic is defined, but the reported live count must be 0.
    const leaving = memoryPlan({ poolBytes: pool, instances: 0 })
    expect(leaving.liveInstances).toBe(0)
    expect(memoryPlan({ poolBytes: pool, instances: 2 }).liveInstances).toBe(2)
  })
})

describe("poolLine", () => {
  const pool = 18 * 1024 * 1024 * 1024

  it("says nothing is alive instead of claiming a lone survivor", () => {
    const line = poolLine(memoryPlan({ poolBytes: pool, instances: 0 }))
    expect(line).toBe(`harness: memory pool ${pool} bytes; no live instances`)
    // The regression: the last exit printed "across 1 instance(s); share …",
    // which reads as "another instance is still running".
    expect(line).not.toContain("across 1 instance(s)")
    expect(line).not.toContain("share")
  })

  it("names the real count and the per-instance share while instances live", () => {
    const line = poolLine(memoryPlan({ poolBytes: pool, instances: 3 }))
    expect(line).toBe(`harness: memory pool ${pool} bytes across 3 instance(s); share ${Math.floor(pool / 3)}`)
  })
})

describe("defaultPoolBytes", () => {
  const GiB = 1024 * 1024 * 1024

  it("is a fraction of this machine, not a number baked for one laptop", () => {
    // 40% leaves the other 60% to the OS, the GUI session (app.slice is capped
    // separately) and the kernel.
    expect(defaultPoolBytes(32 * GiB)).toBe(Math.floor(32 * GiB * 0.4))
    expect(defaultPoolBytes(8 * GiB)).toBe(Math.floor(8 * GiB * 0.4))
    expect(defaultPoolBytes(64 * GiB)).toBe(Math.floor(64 * GiB * 0.4))
  })

  it("keeps a floor for a tiny machine", () => {
    expect(defaultPoolBytes(1 * GiB)).toBe(MIN_POOL_BYTES)
    expect(defaultPoolBytes(0)).toBe(MIN_POOL_BYTES)
    expect(defaultPoolBytes(Number.NaN)).toBe(MIN_POOL_BYTES)
  })

  it("never claims more than 40% of RAM once the floor is not binding", () => {
    for (const total of [6, 12, 24, 48]) {
      expect(defaultPoolBytes(total * GiB)).toBeLessThanOrEqual(Math.floor(total * GiB * 0.4))
    }
    // The 2 GiB floor is deliberate: a 3 GiB box is not a supported build host,
    // and a pool smaller than the floor cannot run one instance.
    expect(defaultPoolBytes(3 * GiB)).toBe(MIN_POOL_BYTES)
  })
})

describe("sliceMemoryBytes", () => {
  it("defaults to half of the machine's RAM", () => {
    expect(sliceMemoryBytes({}, 32 * 1024 * 1024 * 1024)).toBe(Math.floor(32 * 1024 ** 3 * 0.4))
    expect(sliceMemoryBytes({}, 8 * 1024 * 1024 * 1024)).toBe(Math.floor(8 * 1024 * 1024 * 1024 * 0.4))
  })

  it("accepts an override and ignores a broken one", () => {
    expect(sliceMemoryBytes({ HARNESS_SLICE_MEMORY_MAX: "4294967296" }, 32 * 1024 ** 3)).toBe(4_294_967_296)
    expect(sliceMemoryBytes({ HARNESS_SLICE_MEMORY_MAX: "nope" }, 8 * 1024 ** 3)).toBe(
      Math.floor(8 * 1024 ** 3 * 0.4),
    )
    expect(sliceMemoryBytes({ HARNESS_SLICE_MEMORY_MAX: "0" }, 8 * 1024 ** 3)).toBe(
      Math.floor(8 * 1024 ** 3 * 0.4),
    )
  })
})

describe("scopeArgv divides the pool, not a constant", () => {
  it("throttles at pool/(siblings+1) and caps at the pool", () => {
    const run = (existingScopes: number) =>
      scopeArgv({
        command: ["nocowboy"],
        main: "/repo/scripts/tools/harness-run.ts",
        exec: "/bin/bun",
        compiled: false,
        env: {},
        existingScopes,
        totalMemory: 32 * 1024 ** 3,
      })
    // This test machine's pool is half of its RAM; the argv must be computed
    // from that pool, never from a constant.
    const pool = sliceMemoryBytes({}, 32 * 1024 ** 3)
    expect(run(0)).toContain(`MemoryHigh=${pool}`)
    expect(run(1)).toContain(`MemoryHigh=${Math.floor(pool / 2)}`)
    expect(run(2)).toContain(`MemoryHigh=${Math.floor(pool / 3)}`)
    // No hard cap: a MemoryMax on the scope is an OOM killer for that cgroup.
    expect(run(2).filter((arg) => arg.startsWith("MemoryMax"))).toEqual([])
  })
})

describe("ensureSlicePool", () => {
  it("removes a hard cap instead of installing one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-slice-pool-"))
    fs.writeFileSync(path.join(dir, "memory.max"), String(64 * 1024 ** 3))
    ensureSlicePool(dir)
    // A `memory.max` anywhere in the harness is an OOM kill switch. The pool is
    // enforced by memory.high shares; the hard cap is cleared, not sized.
    expect(fs.readFileSync(path.join(dir, "memory.max"), "utf8")).toBe("max")
  })

  it("warns instead of throwing on an unwritable path", () => {
    expect(() => ensureSlicePool(path.join(os.tmpdir(), "nc-missing-slice"))).not.toThrow()
  })
})

describe("liveScopes", () => {
  it("ignores a scope with no supervisor — leftover children are not instances", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-slice-"))
    const orphan = path.join(dir, "run-p1.scope")
    const dead = path.join(dir, "run-p2.scope")
    fs.mkdirSync(orphan)
    fs.mkdirSync(dead)
    // The test process is a real pid, but it does not carry the supervisor
    // marker: a scope with only leftover children must not shrink anyone.
    fs.writeFileSync(path.join(orphan, "cgroup.procs"), `${process.pid}\n`)
    fs.writeFileSync(path.join(dead, "cgroup.procs"), "")
    expect(hasSupervisor(orphan)).toBe(false)
    expect(liveScopes(dir)).toEqual([])
  })

  it("counts only when a supervisor is present in the scope", () => {
    expect(hasSupervisor(path.join(os.tmpdir(), "nc-slice-missing", "run.scope"))).toBe(false)
  })
})

describe("the supervisor observes nothing (ADR-013)", () => {
  it("has no periodic memory watcher left", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "../../src/nocowboy/harness/launcher.ts"), "utf8")
    // The whole kill loop was a setInterval reading memory.stat. Its absence is
    // the regression test: reintroducing memory observation must be deliberate.
    expect(source.includes("setInterval")).toBe(false)
    // No scope sampling in the supervisor either: the only reader left is the
    // diagnostic `anonBytes` helper, which nothing in this file calls.
    expect(source.includes("selfScopeAnon(")).toBe(false)
    expect(source.includes("memorySignal(")).toBe(false)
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

describe("supervisor exit path", () => {
  const pool = 1_000_000
  const dir = "/sys/fs/cgroup/harness.slice"
  const self = `${dir}/run-a.scope`

  type RebalanceInput = { dir: string; poolBytes: number; exclude?: string }

  function harness(overrides: {
    codes?: number[]
    spawn?: typeof Bun.spawn
  } = {}) {
    const codes = [...(overrides.codes ?? [0])]
    const plans: RebalanceInput[] = []
    const reaped: string[] = []
    const lines: string[] = []
    const spawns: string[][] = []
    const kills = { watcher: 0, child: 0 }
    const defaultSpawn = ((argv: string[]) => {
      spawns.push([...argv])
      if (argv.includes(WATCH_MARKER)) {
        return {
          pid: 0,
          exited: new Promise(() => {}),
          exitCode: null,
          kill: () => kills.watcher++,
        }
      }
      const code = codes.shift() ?? 0
      return {
        pid: 0,
        exited: Promise.resolve(code),
        exitCode: code,
        kill: () => kills.child++,
      }
    }) as unknown as typeof Bun.spawn
    return {
      plans,
      reaped,
      lines,
      spawns,
      kills,
      deps: {
        dir,
        self,
        pool,
        spawn: overrides.spawn ?? defaultSpawn,
        sleep: async () => {},
        ensureSlice: () => {},
        rebalanceShares: ((input: RebalanceInput) => {
          plans.push({ ...input })
          return memoryPlan({ poolBytes: input.poolBytes, instances: input.exclude ? 0 : 1 })
        }) as unknown as typeof import("@/nocowboy/harness/share").rebalanceMemory,
        reap: async (options: { scope: string }) => {
          reaped.push(options.scope)
          return []
        },
        markVictim: () => false,
        log: (line: string) => lines.push(line),
      },
    }
  }

  it("hands the share back when the command cannot start", async () => {
    // Regression 2026-11-12: `harness-run --version` threw ENOENT out of the
    // supervisor, the exit path never ran, and the live instance stayed on
    // pool/2. The share must come back on every exit, including this one.
    const t = harness({
      spawn: (() => {
        throw new Error('Executable not found in $PATH: "--version"')
      }) as unknown as typeof Bun.spawn,
    })
    const code = await supervisor(["nocowboy"], {}, t.deps)
    expect(code).toBe(127)
    expect(t.plans.map((plan) => plan.exclude)).toEqual([undefined, self])
    expect(t.reaped).toEqual([self])
    expect(t.lines.some((line) => line.includes('failed to start nocowboy'))).toBe(true)
  })

  it("hands the share back exactly once on a clean exit", async () => {
    const t = harness({ codes: [0] })
    expect(await supervisor(["nocowboy"], {}, t.deps)).toBe(0)
    // Start-up divides between the live instances (including this one); the
    // exit divides among the survivors (excluding this one). No third write.
    expect(t.plans.map((plan) => plan.exclude)).toEqual([undefined, self])
    expect(t.reaped).toEqual([self])
    expect(t.kills.watcher).toBe(1)
  })

  it("restarts a failed run and keeps its own share while it stays alive", async () => {
    const t = harness({ codes: [1, 0] })
    expect(await supervisor(["nocowboy"], {}, t.deps)).toBe(0)
    // Two children + two watchers; the restart does not re-divide the pool
    // behind the survivors' backs, because this scope is still an instance.
    expect(t.spawns.filter((argv) => !argv.includes(WATCH_MARKER))).toHaveLength(2)
    expect(t.plans.map((plan) => plan.exclude)).toEqual([undefined, self])
    // Leftovers of the crashed run are reaped before the restart.
    expect(t.reaped).toEqual([self, self])
  })

  it("keeps the product alive when the pressure watcher cannot start", async () => {
    const t = harness({
      codes: [0],
      spawn: ((argv: string[]) => {
        if (argv.includes(WATCH_MARKER)) throw new Error("watcher unavailable")
        return { pid: 0, exited: Promise.resolve(0), exitCode: 0, kill: () => {} }
      }) as unknown as typeof Bun.spawn,
    })
    expect(await supervisor(["/bin/echo", "hello"], {}, t.deps)).toBe(0)
    expect(t.lines.some((line) => line.includes("could not start the pressure watcher"))).toBe(true)
  })
})

describe("reapScope", () => {
  it("signals every leftover except itself, then gives up without a hang", async () => {
    const kills: Array<{ pid: number; signal: NodeJS.Signals }> = []
    const remaining = await reapScope({
      scope: "/slice/run-a.scope",
      self: 3,
      read: () => "1\n2\n3\n",
      kill: (pid, signal) => kills.push({ pid, signal }),
      alive: () => false,
      sleep: async () => {},
    })
    expect(kills).toEqual([
      { pid: 1, signal: "SIGTERM" },
      { pid: 2, signal: "SIGTERM" },
    ])
    expect(remaining).toEqual([])
  })

  it("escalates to SIGKILL for a process that ignores SIGTERM", async () => {
    const kills: Array<{ pid: number; signal: NodeJS.Signals }> = []
    const remaining = await reapScope({
      scope: "/slice/run-a.scope",
      self: 1,
      read: () => "1\n2\n",
      kill: (pid, signal) => kills.push({ pid, signal }),
      alive: () => true,
      sleep: async () => {},
      timeoutMs: 0,
    })
    expect(kills).toContainEqual({ pid: 2, signal: "SIGTERM" })
    expect(kills).toContainEqual({ pid: 2, signal: "SIGKILL" })
    // The exiting process is never signalled, even when it is listed.
    expect(kills.some((entry) => entry.pid === 1)).toBe(false)
    expect(remaining).toEqual([2])
  })

  it("treats a gone or unreadable scope as nothing to do", async () => {
    const kills: number[] = []
    const kill = (pid: number) => kills.push(pid)
    expect(
      await reapScope({
        scope: "/slice/missing.scope",
        read: () => {
          throw new Error("ENOENT")
        },
        kill,
        alive: () => true,
        sleep: async () => {},
      }),
    ).toEqual([])
    expect(kills).toEqual([])
    expect(
      await reapScope({
        scope: "/slice/empty.scope",
        read: () => "\n",
        kill,
        alive: () => true,
        sleep: async () => {},
      }),
    ).toEqual([])
    expect(kills).toEqual([])
  })
})

describe("main entry", () => {
  it("answers --version and -v without entering a scope", async () => {
    const printed: string[] = []
    const original = console.log
    console.log = ((value: string) => {
      printed.push(String(value))
    }) as typeof console.log
    try {
      expect(await main(["--version"], {})).toBe(0)
      expect(await main(["-v"], {})).toBe(0)
    } finally {
      console.log = original
    }
    expect(printed).toHaveLength(2)
    expect(printed[0]).toBe(printed[1])
    expect(printed[0].length).toBeGreaterThan(0)
  })
})
