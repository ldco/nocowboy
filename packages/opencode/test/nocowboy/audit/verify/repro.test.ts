import { describe, expect, test } from "bun:test"
import {
  checkReproCommand,
  createReproRunner,
  formatReproEvidence,
  parseReproCommand,
  type ReproSpawn,
  type ReproSpawnOptions,
} from "../../../../src/nocowboy/audit/verify/repro"

interface SpawnCall {
  argv: string[]
  options: ReproSpawnOptions
}

function recordingSpawn(
  handler: (argv: readonly string[], options: ReproSpawnOptions) => Promise<{ exitCode: number | null; stdout: string; stderr: string }> = async () => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
  }),
) {
  const calls: SpawnCall[] = []
  const spawn: ReproSpawn = async (argv, options) => {
    calls.push({ argv: [...argv], options })
    return handler(argv, options)
  }
  return { calls, spawn }
}

describe("parseReproCommand", () => {
  test("splits arguments while honouring quotes and escapes", () => {
    expect(parseReproCommand('bun test "test/a b.test.ts" --grep=\'two words\'')).toEqual([
      "bun",
      "test",
      "test/a b.test.ts",
      "--grep=two words",
    ])
    expect(parseReproCommand("python3 -c 'print(1)'")).toEqual(["python3", "-c", "print(1)"])
    expect(parseReproCommand("node script\\ file.js")).toEqual(["node", "script file.js"])
  })

  test("rejects shell metacharacters instead of interpreting them", () => {
    for (const command of [
      "bun test; rm -rf .",
      "bun test | tee out",
      "bun test && curl x",
      "bun test > out.txt",
      "bun test $(whoami)",
      "bun test `whoami`",
      "bun test\nrm -rf .",
    ]) {
      expect(() => parseReproCommand(command)).toThrow(/metacharacter|line break/)
    }
  })

  test("rejects empty and unbalanced commands", () => {
    expect(() => parseReproCommand("   ")).toThrow(/empty/)
    expect(() => parseReproCommand('bun test "unclosed')).toThrow(/unterminated/)
  })
})

describe("checkReproCommand", () => {
  test("refuses mutating binaries, git writes, dependency changes and write flags", () => {
    const denied = [
      "rm -rf build",
      "mv a b",
      "cp a b",
      "mkdir out",
      "touch out",
      "sed -i s/a/b src/x.ts",
      "git commit -m x",
      "git add .",
      "git checkout main",
      "bun install",
      "npm add left-pad",
      "pnpm remove foo",
      "tsc",
      "bun test --write",
      "eslint --fix src",
      "bash -c 'echo hi'",
      "sh script.sh",
    ]
    for (const command of denied) {
      expect(() => checkReproCommand(command)).toThrow()
    }
  })

  test("allows read-only verification commands", () => {
    for (const command of [
      "bun test test/foo.test.ts",
      "bun run typecheck",
      "git status",
      "git diff HEAD",
      "tsc --noEmit",
      "python3 -m pytest tests/unit",
      "node scripts/repro.mjs --flag",
    ]) {
      expect(checkReproCommand(command).argv.length).toBeGreaterThan(0)
    }
  })
})

describe("createReproRunner", () => {
  test("runs an argv array through the injected spawn, never a shell string", async () => {
    const { calls, spawn } = recordingSpawn(async () => ({ exitCode: 3, stdout: "boom", stderr: "detail" }))
    const runner = createReproRunner({ spawn })
    const result = await runner.run({
      command: 'bun test "test/a b.test.ts"',
      cwd: "/repo",
      env: { NOCOWBOY_REPRO: "1" },
    })
    expect(result.status).toBe("completed")
    expect(result.exitCode).toBe(3)
    expect(result.stdout).toBe("boom")
    expect(result.stderr).toBe("detail")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.argv).toEqual(["bun", "test", "test/a b.test.ts"])
    expect(calls[0]!.options.cwd).toBe("/repo")
    expect(calls[0]!.options.env.NOCOWBOY_REPRO).toBe("1")
  })

  test("a blocked command never reaches spawn", async () => {
    const { calls, spawn } = recordingSpawn()
    const runner = createReproRunner({ spawn })
    for (const command of ["rm -rf .", "git commit -m x", "echo hi > out.txt", "bun install"]) {
      const result = await runner.run({ command })
      expect(result.status).toBe("blocked")
      expect(result.blockedReason).toBeTruthy()
    }
    expect(calls).toHaveLength(0)
  })

  test("enforces a hard timeout and aborts the spawn signal (the kill trigger)", async () => {
    let signal: AbortSignal | undefined
    const { spawn } = recordingSpawn(
      async (_argv, options) =>
        new Promise((resolve) => {
          signal = options.signal
          setTimeout(() => resolve({ exitCode: 0, stdout: "", stderr: "" }), 100)
        }),
    )
    const runner = createReproRunner({ spawn })
    const started = Date.now()
    const result = await runner.run({ command: "bun test", timeoutMs: 10 })
    expect(result.status).toBe("timed-out")
    expect(result.timedOut).toBe(true)
    expect(signal?.aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(90)
  })

  test("rejects an invalid timeout", async () => {
    const { calls, spawn } = recordingSpawn()
    const runner = createReproRunner({ spawn })
    const result = await runner.run({ command: "bun test", timeoutMs: 0 })
    expect(result.status).toBe("blocked")
    expect(result.blockedReason).toContain("timeout")
    expect(calls).toHaveLength(0)
  })

  test("clips very large output", async () => {
    const { spawn } = recordingSpawn(async () => ({ exitCode: 1, stdout: "x".repeat(100), stderr: "" }))
    const runner = createReproRunner({ spawn, maxOutputChars: 20 })
    const result = await runner.run({ command: "bun test" })
    expect(result.stdout.startsWith("x".repeat(20))).toBe(true)
    expect(result.stdout).toContain("truncated")
  })

  test("a tree fingerprint change turns the run into a write violation", async () => {
    const { spawn } = recordingSpawn(async () => ({ exitCode: 0, stdout: "ok", stderr: "" }))
    const snapshots = ["before", "after"]
    const runner = createReproRunner({ spawn, snapshot: async () => snapshots.shift() ?? "after" })
    const result = await runner.run({ command: "bun test" })
    expect(result.status).toBe("write-violation")
    expect(result.treeChanged).toBe(true)
    expect(result.exitCode).toBe(0)
  })

  test("an unchanged tree fingerprint keeps the run completed", async () => {
    const { spawn } = recordingSpawn()
    const runner = createReproRunner({ spawn, snapshot: async () => "same" })
    const result = await runner.run({ command: "bun test" })
    expect(result.status).toBe("completed")
    expect(result.treeChanged).toBeUndefined()
  })

  test("an unavailable snapshot is not treated as a violation", async () => {
    const { spawn } = recordingSpawn()
    const runner = createReproRunner({ spawn, snapshot: async () => null })
    const result = await runner.run({ command: "bun test" })
    expect(result.status).toBe("completed")
  })

  test("spawn failures are reported, not thrown", async () => {
    const { spawn } = recordingSpawn(async () => {
      throw new Error("ENOENT")
    })
    const runner = createReproRunner({ spawn })
    const result = await runner.run({ command: "bun test" })
    expect(result.status).toBe("spawn-error")
    expect(result.stderr).toContain("ENOENT")
  })
})

describe("formatReproEvidence", () => {
  test("names the command and the outcome for every status", () => {
    const base = { command: "bun test", exitCode: 1, stdout: "", stderr: "", durationMs: 5, timedOut: false, status: "completed" as const }
    expect(formatReproEvidence(base)[0]).toContain("bun test")
    expect(formatReproEvidence({ ...base, status: "timed-out", timedOut: true })[0]).toContain("timed out")
    expect(formatReproEvidence({ ...base, status: "blocked", blockedReason: "not read-only" })[0]).toContain("not read-only")
    expect(formatReproEvidence({ ...base, status: "spawn-error", stderr: "ENOENT" })[0]).toContain("ENOENT")
    expect(formatReproEvidence({ ...base, status: "write-violation" })[0]).toContain("working tree")
  })
})
