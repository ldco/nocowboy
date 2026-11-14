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

// ADR-025: a ticket's own proof becomes the feature's proof. The derivation is
// conservative by design — a wrong invented command is worse than none.
import { deriveVerify, isRunnableCommandLine } from "../../../src/nocowboy/roadmap/verify"

function body(lines: string[]): string {
  return lines.join("\n")
}

describe("isRunnableCommandLine", () => {
  it("accepts a single runnable command from a known program", () => {
    expect(isRunnableCommandLine("pnpm run test:contract")).toBe(true)
    expect(isRunnableCommandLine("bash -n scripts/backup-db.sh")).toBe(true)
    expect(isRunnableCommandLine("node scripts/check-doc-entrypoints.mjs")).toBe(true)
    expect(isRunnableCommandLine("  bun test test/x.test.ts  ")).toBe(true)
  })

  it("keeps a quoted shell metacharacter inside a single command", () => {
    expect(isRunnableCommandLine('sqlite3 "file:data/sqlite.db?mode=ro" "SELECT COUNT(*) FROM consent_records;"')).toBe(true)
    expect(isRunnableCommandLine('rg -n "services/consent" src tests')).toBe(true)
  })

  it("rejects comments, echo, shell sequencing and env-prefixed fragments", () => {
    expect(isRunnableCommandLine("")).toBe(false)
    expect(isRunnableCommandLine("# not a command")).toBe(false)
    expect(isRunnableCommandLine('echo "exit=$?"')).toBe(false)
    expect(isRunnableCommandLine("pnpm run test:contract; echo done")).toBe(false)
    expect(isRunnableCommandLine("pnpm a | tee out.log")).toBe(false)
    expect(isRunnableCommandLine("PATH=/tmp/fakebin:$PATH scripts/backup-db.sh --remote")).toBe(false)
  })
})

describe("deriveVerify", () => {
  it("maps each runnable line of a Verification bash block to a cmd directive", () => {
    const ticket = body([
      "# OPS-03",
      "",
      "## 4. Verification",
      "",
      "```bash",
      "bash -n scripts/backup-db.sh",
      'echo "exit=$?"',
      "pnpm run test:contract",
      "```",
    ])
    expect(deriveVerify(ticket)).toEqual([
      { type: "cmd", command: "bash -n scripts/backup-db.sh" },
      { type: "cmd", command: "pnpm run test:contract" },
    ])
  })

  it("uses a suggested roadmap-metadata JSON verify block verbatim", () => {
    const ticket = body([
      "# C0-05",
      "",
      "## 7. Предлагаемые roadmap-метаданные",
      "",
      "```json",
      JSON.stringify({
        id: "c0-05",
        verify: [
          { type: "file", path: "./docs/architecture/core-diff.md" },
          { type: "cmd", command: "node scripts/core-diff-check.mjs" },
        ],
      }),
      "```",
    ])
    expect(deriveVerify(ticket)).toEqual([
      { type: "file", path: "./docs/architecture/core-diff.md" },
      { type: "cmd", command: "node scripts/core-diff-check.mjs" },
    ])
  })

  it("prefers the metadata JSON over the verification bash block", () => {
    const ticket = body([
      "# T",
      "## 4. Verification",
      "```bash",
      "pnpm run from-bash",
      "```",
      "## 7. Suggested roadmap metadata",
      "```json",
      JSON.stringify({ verify: [{ type: "cmd", command: "pnpm run from-json" }] }),
      "```",
    ])
    expect(deriveVerify(ticket)).toEqual([{ type: "cmd", command: "pnpm run from-json" }])
  })

  it("returns nothing when the ticket carries no runnable proof", () => {
    expect(deriveVerify("")).toEqual([])
    expect(deriveVerify(body(["# X", "## Verification", "see the reviewer, no commands"]))).toEqual([])
    expect(deriveVerify(body(["# X", "## Verification", "```bash", 'echo "ok"', "```"]))).toEqual([])
  })

  it("rejects a JSON block that names a non-runnable type", () => {
    const ticket = body([
      "# X",
      "## Suggested roadmap metadata",
      "```json",
      JSON.stringify({ verify: [{ type: "agent", path: "./whatever" }] }),
      "```",
    ])
    expect(deriveVerify(ticket)).toEqual([])
  })
})
