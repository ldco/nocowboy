// Verify-directive compilation: the proof gate turns a roadmap `verify` entry
// into a shell command that finish can run.
//
// The failing case this suite pins: verify directives run with the repository
// root as cwd, whose bunfig.toml points bun at a non-existent test root, so a
// root-relative `bun test packages/opencode/test/x.test.ts` exits 1 without
// running anything. A test path under a workspace package must therefore be
// compiled to run from that package root.

import { describe, expect, it } from "bun:test"
import { compileVerify } from "../../../src/nocowboy/roadmap/verify"

function compile(verify: unknown[], workspaceDirs?: readonly string[]) {
  return workspaceDirs ? compileVerify({ verify }, workspaceDirs) : compileVerify({ verify })
}

describe("compileVerify", () => {
  it("runs a test directive from the workspace package root", () => {
    const result = compile([{ type: "test", path: "packages/opencode/test/nocowboy/roadmap/verify.test.ts" }])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands).toEqual([
      {
        source: "test:packages/opencode/test/nocowboy/roadmap/verify.test.ts",
        cmd: "cd 'packages/opencode' && bun test 'test/nocowboy/roadmap/verify.test.ts'",
      },
    ])
  })

  it("normalises a leading ./ and backslashes before resolving the package", () => {
    const result = compile([{ type: "test", path: "./packages/plugin/test/index.test.ts" }])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands[0]?.cmd).toBe("cd 'packages/plugin' && bun test 'test/index.test.ts'")
  })

  it("keeps the root-relative form for a path outside every workspace package", () => {
    const result = compile([
      { type: "test", path: "test/root-level.test.ts" },
      { type: "test", path: "scripts/verify.test.ts" },
    ])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands.map((command) => command.cmd)).toEqual([
      "bun test 'test/root-level.test.ts'",
      "bun test 'scripts/verify.test.ts'",
    ])
  })

  it("does not treat the workspace directory or a bare package directory as a test target", () => {
    const result = compile([
      { type: "test", path: "packages" },
      { type: "test", path: "packages/opencode" },
    ])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands.map((command) => command.cmd)).toEqual(["bun test 'packages'", "bun test 'packages/opencode'"])
  })

  it("honours an explicit workspace directory list", () => {
    const result = compile(
      [{ type: "test", path: "apps/web/test/page.test.ts" }, { type: "test", path: "packages/opencode/test/x.test.ts" }],
      ["apps"],
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands.map((command) => command.cmd)).toEqual([
      "cd 'apps/web' && bun test 'test/page.test.ts'",
      "bun test 'packages/opencode/test/x.test.ts'",
    ])
  })

  it("leaves file, grep, cmd and typecheck compilations unchanged", () => {
    const result = compile([
      { type: "file", path: "docs/features/audit-incremental-budget.md" },
      { type: "grep", path: "package.json", pattern: '"typecheck"' },
      { type: "cmd", command: "bun run lint" },
      { type: "typecheck" },
    ])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands.map((command) => command.cmd)).toEqual([
      "test -f 'docs/features/audit-incremental-budget.md'",
      "grep -q -e '\"typecheck\"' 'package.json'",
      "bun run lint",
      "bun run typecheck",
    ])
  })

  it("refuses an unknown directive type", () => {
    const result = compile([{ type: "telepathy", path: "x" }])

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('verify[0] has unknown type "telepathy"')
  })
})
