import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import {
  UNSAFE_RULES,
  isAllowedProcessSeam,
  isEntrypoint,
  isProcessEntrypoint,
  scanUnsafeSource,
  type UnsafeRuleId,
} from "../../../../src/nocowboy/audit/rules/unsafe"

const FIXTURES = join(import.meta.dir, "fixtures")

function read(rule: string, kind: "fail" | "pass"): string {
  return readFileSync(join(FIXTURES, rule, `${kind}.ts`), "utf-8")
}

function findings(rule: UnsafeRuleId, source: string, path = `packages/opencode/src/fixture/${rule}.ts`) {
  return scanUnsafeSource(path, source).filter((finding) => finding.ruleId === `quality-ratchet/${rule}`)
}

const CASES: UnsafeRuleId[] = [
  "non-null-assertion",
  "floating-promise",
  "unawaited-async-call",
  "process-exit",
  "raw-child-process",
  "spawn-without-cleanup",
  "listener-without-removal",
  "timer-without-clear",
]

describe("unsafe AST rules — fail/pass fixtures", () => {
  for (const rule of CASES) {
    test(`${rule} finds the fail fixture`, () => {
      const path = `packages/opencode/src/fixture/${rule}.ts`
      const hits = findings(rule, read(rule, "fail"), path)
      expect(hits).toHaveLength(1)
      expect(hits[0]!.path).toBe(path)
      expect(hits[0]!.line).toBeGreaterThanOrEqual(1)
      expect(hits[0]!.evidence[0]).toContain(`${path}:${hits[0]!.line}`)
      expect(hits[0]!.detector).toBe("deterministic")
      expect(hits[0]!.confidence).toBe("confirmed")
    })

    test(`${rule} accepts the pass fixture`, () => {
      expect(findings(rule, read(rule, "pass"))).toHaveLength(0)
    })
  }
})

describe("orphan MCP proxy class", () => {
  test("spawn without cleanup produces a file:line finding", () => {
    const path = "packages/opencode/src/nocowboy/mcp/orphan-fixture.ts"
    const hits = findings("spawn-without-cleanup", readFileSync(join(FIXTURES, "mcp-proxy", "orphan.ts"), "utf-8"), path)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.path).toBe(path)
    expect(hits[0]!.line).toBe(4)
    expect(hits[0]!.message).toContain("spawn result is not stored")
  })

  test("the cleanup version (unref) produces no spawn finding", () => {
    const path = "packages/opencode/src/nocowboy/mcp/cleanup-fixture.ts"
    const source = readFileSync(join(FIXTURES, "mcp-proxy", "cleanup.ts"), "utf-8")
    expect(findings("spawn-without-cleanup", source, path)).toHaveLength(0)
  })

  test("a spawned handle returned to its owner is not flagged", () => {
    const source = `
import { spawn } from "node:child_process"
export function start() {
  return spawn("node", ["server.js"], { stdio: "ignore" })
}
`
    expect(findings("spawn-without-cleanup", source)).toHaveLength(0)
  })
})

describe("process-exit scope", () => {
  test("entrypoints may exit", () => {
    const source = "export function stop() { process.exit(0) }\n"
    expect(isEntrypoint("packages/opencode/src/index.ts")).toBe(true)
    expect(isEntrypoint("packages/opencode/src/cli/cmd/serve.ts")).toBe(true)
    expect(isEntrypoint("packages/opencode/bin/nocowboy.ts")).toBe(true)
    expect(findings("process-exit", source, "packages/opencode/src/index.ts")).toHaveLength(0)
  })

  test("library modules may not exit", () => {
    const source = "export function stop() { process.exit(0) }\n"
    expect(isEntrypoint("packages/opencode/src/nocowboy/mcp/proxy.ts")).toBe(false)
    expect(findings("process-exit", source, "packages/opencode/src/nocowboy/mcp/proxy.ts")).toHaveLength(1)
  })
})

describe("raw child_process scope", () => {
  test("the allowed seams are the only places that may import child_process", () => {
    expect(isAllowedProcessSeam("packages/opencode/src/util/process.ts")).toBe(true)
    expect(isAllowedProcessSeam("packages/core/src/cross-spawn-spawner.ts")).toBe(true)
    expect(isAllowedProcessSeam("packages/opencode/src/cli/cmd/db.ts")).toBe(false)
    const source = 'import { spawn } from "node:child_process"\nexport const x = spawn\n'
    expect(
      scanUnsafeSource("packages/opencode/src/util/process.ts", source).filter(
        (finding) => finding.ruleId === "quality-ratchet/raw-child-process",
      ),
    ).toHaveLength(0)
  })

  test("a type-only import is not a raw runtime dependency", () => {
    const source = 'import type { ChildProcess } from "node:child_process"\nexport type P = ChildProcess\n'
    expect(findings("raw-child-process", source)).toHaveLength(0)
    const named = 'import { type ChildProcess } from "node:child_process"\nexport type P = ChildProcess\n'
    expect(findings("raw-child-process", named)).toHaveLength(0)
    const mixed = 'import { spawn, type ChildProcess } from "node:child_process"\nexport const p = spawn\nexport type P = ChildProcess\n'
    expect(findings("raw-child-process", mixed)).toHaveLength(1)
  })
})

describe("spawn ownership without a kill (ADR-013)", () => {
  test("awaiting the exit is ownership: the supervisor must not kill the product", () => {
    const source = `
import { spawn } from "node:child_process"
export async function supervise() {
  const child = spawn("nocowboy", [])
  return (await child.exited) ?? 1
}
`
    expect(findings("spawn-without-cleanup", source)).toHaveLength(0)
  })

  test("reading exited without awaiting is a floating promise, not a cleanup", () => {
    const source = `
import { spawn } from "node:child_process"
export function supervise() {
  const child = spawn("nocowboy", [])
  void child.exited
}
`
    const hits = findings("spawn-without-cleanup", source)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.message).toContain("`child` has no kill/unref/disconnect")
  })

  test("a conditionally assigned watcher is a stored handle and its kill counts", () => {
    const source = `
import { spawn } from "node:child_process"
export async function supervise(enabled: boolean) {
  const child = spawn("nocowboy", [])
  const watcher = enabled ? spawn("nocowboy", ["--watch"]) : undefined
  const code = (await child.exited) ?? 1
  watcher?.kill()
  return code
}
`
    expect(findings("spawn-without-cleanup", source)).toHaveLength(0)
  })

  test("a conditionally assigned watcher without a kill is still flagged", () => {
    const source = `
import { spawn } from "node:child_process"
export async function supervise(enabled: boolean) {
  const child = spawn("nocowboy", [])
  const watcher = enabled ? spawn("nocowboy", ["--watch"]) : undefined
  void watcher
  return (await child.exited) ?? 1
}
`
    const hits = findings("spawn-without-cleanup", source)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.message).toContain("`watcher` has no kill/unref/disconnect")
  })
})

describe("process listener scope", () => {
  test("the process entrypoint keeps its SIGTERM handler for the process lifetime", () => {
    const source = `process.on("SIGTERM", () => process.exit(75))\n`
    expect(findings("listener-without-removal", source, "packages/opencode/src/index.ts")).toHaveLength(0)
  })

  test("a library module still has to remove its process listener", () => {
    const source = `process.on("SIGTERM", () => process.exit(75))\n`
    const hits = findings("listener-without-removal", source, "packages/opencode/src/nocowboy/runtime/signal.ts")
    expect(hits).toHaveLength(1)
    expect(hits[0]!.message).toContain("`process.on` is never removed")
  })

  test("isProcessEntrypoint covers the binary entry, not a command inside it", () => {
    expect(isProcessEntrypoint("packages/opencode/src/index.ts")).toBe(true)
    expect(isProcessEntrypoint("packages/opencode/bin/nocowboy.ts")).toBe(true)
    expect(isProcessEntrypoint("packages/opencode/src/cli/cmd/serve.ts")).toBe(false)
    expect(isProcessEntrypoint("packages/opencode/src/cli/cmd/tui/context/exit.tsx")).toBe(false)
    expect(isProcessEntrypoint("packages/opencode/src/nocowboy/runtime/signal.ts")).toBe(false)
  })
})

describe("rule catalog", () => {
  test("every unsafe rule is registered in CORE_RULES with a semver", () => {
    const registry = coreRegistry()
    expect(UNSAFE_RULES).toHaveLength(8)
    for (const rule of UNSAFE_RULES) {
      const registered = registry.get("typescript", rule.ruleId)
      expect(registered?.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(registered?.detector).toBe("deterministic")
    }
  })

  test("the finding rule ids are the baseline keys with the registry prefix", () => {
    expect(UNSAFE_RULES.map((rule) => rule.ruleId)).toEqual(UNSAFE_RULES.map((rule) => `quality-ratchet/${rule.id}`))
  })
})
